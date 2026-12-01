// Read the text out of a mentor's uploaded study material, entirely in the browser (nothing is uploaded
// except the extracted text). Supports .txt/.md/.csv, .docx, .pptx and .pdf.

export const MAX_SOURCE_CHARS = 12_000
export const ACCEPTED_FILE_TYPES = '.txt,.md,.csv,.docx,.pptx,.pdf'
const MAX_FILE_BYTES = 25 * 1024 * 1024

/** Minimal ZIP reader (DOCX/PPTX are ZIP files) using the browser's built-in DecompressionStream. */
async function readZipEntries(buffer, wanted) {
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
    found.push({ name, xml: decoder.decode(bytes) })
  }
  return found
}

function xmlText(xml, paragraphTag) {
  return xml
    .replace(new RegExp(`</${paragraphTag}>`, 'g'), '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

async function pdfText(buffer) {
  const pdfjs = await import('pdfjs-dist')
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  const pdf = await pdfjs.getDocument({ data: buffer }).promise
  const pages = []
  let length = 0
  for (let page = 1; page <= pdf.numPages && length < MAX_SOURCE_CHARS; page += 1) {
    const content = await (await pdf.getPage(page)).getTextContent()
    const text = content.items.map((item) => item.str).join(' ')
    pages.push(text)
    length += text.length
  }
  await pdf.destroy()
  return pages.join('\n')
}

/** Return `{ text, truncated }` for an uploaded file, or throw an Error with a mentor-friendly message. */
export async function extractTextFromFile(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error('Files must be 25 MB or smaller.')
  const extension = file.name.split('.').pop().toLowerCase()
  let text
  if (['txt', 'md', 'csv'].includes(extension)) {
    text = await file.text()
  } else if (extension === 'docx') {
    const [doc] = await readZipEntries(await file.arrayBuffer(), (name) => name === 'word/document.xml')
    if (!doc) throw new Error('This Word file has no readable text.')
    text = xmlText(doc.xml, 'w:p')
  } else if (extension === 'pptx') {
    const slides = await readZipEntries(await file.arrayBuffer(), (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    slides.sort((a, b) => Number(a.name.match(/\d+/)[0]) - Number(b.name.match(/\d+/)[0]))
    text = slides.map((slide) => xmlText(slide.xml, 'a:p')).join('\n')
  } else if (extension === 'pdf') {
    text = await pdfText(await file.arrayBuffer())
  } else {
    throw new Error('Upload a PDF, Word (.docx), PowerPoint (.pptx) or text file.')
  }
  const clean = text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
  if (clean.length < 50) {
    throw new Error(extension === 'pdf'
      ? 'No text found in this PDF. Scanned pages are images; upload a PDF with selectable text instead.'
      : 'This file has too little text to write questions from.')
  }
  return { text: clean.slice(0, MAX_SOURCE_CHARS), truncated: clean.length > MAX_SOURCE_CHARS }
}
