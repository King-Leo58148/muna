// Read the text out of a mentor's uploaded study material, entirely in the browser. Supports .txt/.md/.csv,
// .docx, .pptx and .pdf. Slides and PDF pages that hold diagrams are also captured as small images so the AI
// can write "find the value" questions about them; only the text and those few images leave the computer.

export const MAX_SOURCE_CHARS = 12_000
export const ACCEPTED_FILE_TYPES = '.txt,.md,.csv,.docx,.pptx,.pdf'
const MAX_FILE_BYTES = 25 * 1024 * 1024
/** Diagrams sent to the AI per file. Each costs input tokens, so only the clearest few are kept. */
export const MAX_FIGURES = 8
/** Longest side of a captured diagram: readable labels and values, at a fraction of full-size token cost. */
const FIGURE_MAX_PX = 768
/** Vision APIs reject tiny images; a capture below this is upscaled before sending. */
const FIGURE_MIN_PX = 96
/** JPEG quality: 0.72 keeps 25 MB of slides inside a few hundred KB per diagram. */
const FIGURE_JPEG_QUALITY = 0.72
const MAX_PDF_PAGES_SCANNED = 80

/** Minimal ZIP reader (DOCX/PPTX are ZIP files) using the browser's built-in DecompressionStream. */
async function readZipEntries(buffer, wanted, { binary = false } = {}) {
  const view = new DataView(buffer)
  let eocd = -1
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65_557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('This file looks damaged. Save it again and retry.')
  const entries = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  const decoder = new TextDecoder()
  const found = []
  for (let n = 0; n < entries; n += 1) {
    const method = view.getUint16(offset + 10, true)
    const size = view.getUint32(offset + 20, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localOffset = view.getUint32(offset + 42, true)
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameLength))
    offset += 46 + nameLength + extraLength + commentLength
    if (!wanted(name)) continue
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true)
    const raw = new Uint8Array(buffer, dataStart, size)
    let bytes = raw
    if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      bytes = new Uint8Array(await new Response(stream).arrayBuffer())
    } else if (method !== 0) {
      continue
    }
    found.push(binary ? { name, bytes } : { name, xml: decoder.decode(bytes) })
  }
  return found
}

function xmlText(xml, paragraphTag) {
  return xml
    .replace(new RegExp(`</${paragraphTag}>`, 'g'), '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

/** Shrink a canvas or bitmap to a JPEG data URL no larger than FIGURE_MAX_PX on its longest side.
 * Vision APIs (Groq and friends) reject anything under 32 px per side, so tiny captures are upscaled too. */
function toJpeg(source, width, height) {
  const size = Math.max(width, height) || 1
  const scale = Math.min(FIGURE_MAX_PX / size, Math.max(1, FIGURE_MIN_PX / size))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(FIGURE_MIN_PX, Math.round(width * scale))
  canvas.height = Math.max(FIGURE_MIN_PX, Math.round(height * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff' // transparent PNG diagrams would otherwise turn black
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', FIGURE_JPEG_QUALITY)
}

/** Bounds of the non-white content of a canvas, with a small margin, so a diagram fills the captured image. */
function contentBounds(canvas) {
  const { width, height } = canvas
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height)
  let top = height
  let left = width
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      if (data[i] < 235 || data[i + 1] < 235 || data[i + 2] < 235) {
        if (y < top) top = y
        if (y > bottom) bottom = y
        if (x < left) left = x
        if (x > right) right = x
      }
    }
  }
  if (right < 0) return { x: 0, y: 0, width, height }
  const pad = Math.round(Math.max(width, height) * 0.02)
  const x = Math.max(0, left - pad)
  const y = Math.max(0, top - pad)
  return { x, y, width: Math.min(width, right + pad + 1) - x, height: Math.min(height, bottom + pad + 1) - y }
}

async function pdfContent(buffer, { withFigures }) {
  const pdfjs = await import('pdfjs-dist')
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  const pdf = await pdfjs.getDocument({ data: buffer }).promise
  const pages = []
  const candidates = []
  let length = 0
  const imageOps = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject])
  const lastPage = Math.min(pdf.numPages, MAX_PDF_PAGES_SCANNED)
  for (let number = 1; number <= lastPage; number += 1) {
    const page = await pdf.getPage(number)
    if (length < MAX_SOURCE_CHARS) {
      const text = (await page.getTextContent()).items.map((item) => item.str).join(' ')
      pages.push(text)
      length += text.length
    }
    if (withFigures) {
      // Circuit and block diagrams are usually many drawn lines (paths) or a pasted picture.
      const { fnArray } = await page.getOperatorList()
      let paths = 0
      let images = 0
      for (const op of fnArray) {
        if (op === pdfjs.OPS.constructPath) paths += 1
        else if (imageOps.has(op)) images += 1
      }
      candidates.push({ number, paths, images })
    }
  }
  const figures = []
  if (withFigures) {
    // A picture on most pages is a logo or slide template, not a diagram.
    const templated = candidates.filter((c) => c.images > 0).length > candidates.length * 0.6
    const chosen = candidates
      .map((c) => ({ ...c, score: c.paths + (templated ? 0 : c.images * 20) }))
      .filter((c) => c.paths >= 15 || (!templated && c.images > 0))
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_FIGURES)
      .sort((a, b) => a.number - b.number)
    for (const candidate of chosen) {
      const page = await pdf.getPage(candidate.number)
      const base = page.getViewport({ scale: 1 })
      // Render sharp, crop the white margins, then shrink: small labels like "R1 = 2 kΩ" stay readable.
      const viewport = page.getViewport({ scale: Math.min(3, (FIGURE_MAX_PX * 2) / Math.max(base.width, base.height)) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      const context = canvas.getContext('2d', { willReadFrequently: true })
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: context, viewport }).promise
      const box = contentBounds(canvas)
      const cropped = document.createElement('canvas')
      cropped.width = box.width
      cropped.height = box.height
      cropped.getContext('2d').drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height)
      figures.push({ label: `Page ${candidate.number}`, dataUrl: toJpeg(cropped, cropped.width, cropped.height) })
    }
  }
  await pdf.destroy()
  return { text: pages.join('\n'), figures }
}

/** Pictures placed on slides (diagrams pasted as PNG/JPEG). Logos repeated across slides and tiny icons are skipped. */
async function pptxFigures(buffer, slideCount) {
  const rels = await readZipEntries(buffer, (name) => /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(name))
  const usage = new Map() // media file -> slide numbers
  for (const rel of rels) {
    const slide = Number(rel.name.match(/slide(\d+)\.xml/)[1])
    for (const [, target] of rel.xml.matchAll(/Target="\.\.\/media\/([^"]+\.(?:png|jpe?g|gif|bmp|webp))"/gi)) {
      if (!usage.has(target)) usage.set(target, new Set())
      usage.get(target).add(slide)
    }
  }
  const wanted = new Map([...usage].filter(([, slides]) => slideCount < 4 || slides.size <= slideCount / 2))
  if (!wanted.size) return []
  const media = await readZipEntries(buffer, (name) => wanted.has(name.replace('ppt/media/', '')), { binary: true })
  const figures = []
  const ordered = media
    .filter((item) => item.bytes.byteLength >= 2 * 1024) // line diagrams compress small; pixel size is checked below
    .map((item) => ({ ...item, slide: Math.min(...wanted.get(item.name.replace('ppt/media/', ''))) }))
    .sort((a, b) => a.slide - b.slide)
  for (const item of ordered) {
    if (figures.length >= MAX_FIGURES) break
    try {
      const bitmap = await createImageBitmap(new Blob([item.bytes]))
      if (Math.max(bitmap.width, bitmap.height) >= 200) {
        figures.push({ label: `Slide ${item.slide}`, dataUrl: toJpeg(bitmap, bitmap.width, bitmap.height) })
      }
      bitmap.close()
    } catch {
      // Not an image the browser can draw; skip it.
    }
  }
  return figures
}

/**
 * Return `{ text, truncated, figures }` for an uploaded file, or throw an Error with a mentor-friendly message.
 * `figures` holds diagram images ({ label, dataUrl }) from PDFs and slides when `withFigures` is set.
 */
export async function extractTextFromFile(file, { withFigures = false } = {}) {
  if (file.size > MAX_FILE_BYTES) throw new Error('Files must be 25 MB or smaller.')
  const extension = file.name.split('.').pop().toLowerCase()
  let text
  let figures = []
  if (['txt', 'md', 'csv'].includes(extension)) {
    text = await file.text()
  } else if (extension === 'docx') {
    const [doc] = await readZipEntries(await file.arrayBuffer(), (name) => name === 'word/document.xml')
    if (!doc) throw new Error('This Word file has no readable text.')
    text = xmlText(doc.xml, 'w:p')
  } else if (extension === 'pptx') {
    const buffer = await file.arrayBuffer()
    const slides = await readZipEntries(buffer, (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    slides.sort((a, b) => Number(a.name.match(/\d+/)[0]) - Number(b.name.match(/\d+/)[0]))
    text = slides.map((slide) => xmlText(slide.xml, 'a:p')).join('\n')
    if (withFigures) figures = await pptxFigures(buffer, slides.length)
  } else if (extension === 'pdf') {
    ;({ text, figures } = await pdfContent(await file.arrayBuffer(), { withFigures }))
  } else {
    throw new Error('Upload a PDF, Word (.docx), PowerPoint (.pptx) or text file.')
  }
  const clean = text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
  if (clean.length < 50 && !figures.length) {
    throw new Error(extension === 'pdf'
      ? 'No text found in this PDF. Scanned pages are images; upload a PDF with selectable text instead.'
      : 'This file has too little text to write questions from.')
  }
  return { text: clean.slice(0, MAX_SOURCE_CHARS), truncated: clean.length > MAX_SOURCE_CHARS, figures }
}
