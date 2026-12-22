import { Fragment, useEffect, useRef, useState } from 'react'
import type { ClipboardEvent as ReactClipboardEvent, CSSProperties, DragEvent as ReactDragEvent } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import logo from './logo.png'
import type {
  ChatEvent,
  ChatMessage,
  Conversation,
  ConversationMeta,
  DocAttachment,
  ImageAttachment,
  McpStatus,
  Settings,
  UsageReport
} from '@shared/types'
import SettingsModal from './SettingsModal'
import { BROWSER_DECODABLE_MIMES, IMAGE_EXT_RE, dedupeDecisions, hashBytes, sniffImageMime } from '@shared/imaging'
import { capDocText, classifyDoc, formatBytes, type DocKind } from '@shared/files'

const MAX_IMAGES = 4 // attachments per message
const MAX_IMAGE_EDGE = 2048 // px on the long edge after downscaling
const MAX_DOCS = 4 // document attachments per message (images + docs ≤ 8 by construction)
const MAX_NATIVE_PDF_BYTES = 10 * 1024 * 1024 // PDFs up to this size also keep their bytes for native file parts

// Chunked base64 for file bytes — a naive spread of a multi-MB buffer
// into String.fromCharCode overflows the argument stack.
function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const DOC_LABEL: Record<DocKind, string> = { pdf: 'PDF', docx: 'DOC', xlsx: 'XLS', pptx: 'PPT', text: 'TXT' }

// Sidebar project folder: a real folder glyph, open while the folder is
// expanded and closed while collapsed — the tiny text chevron alone read
// as a dot, so folder-vs-chat was unclear.
function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg className="ficon" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {open ? (
        <>
          <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4.6a1.5 1.5 0 0 1 1.1.5L11.6 6H20a1.5 1.5 0 0 1 1.5 1.5V10H2.5z" opacity=".55" />
          <path d="M2.2 11.4A1.5 1.5 0 0 1 3.6 9.8h17.5a1.5 1.5 0 0 1 1.4 2L20.8 18a1.5 1.5 0 0 1-1.5 1.1H5.2a1.5 1.5 0 0 1-1.4-1.1z" />
        </>
      ) : (
        <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4.6a1.5 1.5 0 0 1 1.1.5L11.6 6H20a1.5 1.5 0 0 1 1.5 1.5V18A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18z" />
      )}
    </svg>
  )
}

// One attached document, shown in the composer's strip (with a remove
// button) and in message history (without).
function DocChip({ d, onRemove }: { d: DocAttachment; onRemove?: () => void }) {
  return (
    <div className="attach-doc">
      <span className="doc-kind">{DOC_LABEL[d.kind]}</span>
      <span className="doc-name" title={d.name}>
        {d.name}
      </span>
      <span className="doc-meta">
        {formatBytes(d.size)}
        {d.pages ? ` • ${d.pages} pages` : ''}
      </span>
      {onRemove && (
        <button className="x" title="Remove file" onClick={onRemove}>
          ×
        </button>
      )}
    </div>
  )
}

// A decoded image: the attachment to store, plus its SOURCE pixel
// dimensions (before downscale). Dimensions are batch-transient — the
// paste dedupe gate compares clipboard format twins by them — and are
// never stored on the attachment itself.
interface DecodedImage {
  attachment: ImageAttachment
  width: number
  height: number
}

// Pasted/dropped image → decoded image: decode, downscale to at most
// MAX_IMAGE_EDGE on the long edge via canvas, and re-encode as PNG. The
// downscale keeps conversation files (base64 inline) and provider payloads
// sane for full-screen screenshots.
async function fileToAttachment(file: Blob): Promise<DecodedImage> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image()
      i.onload = () => res(i)
      i.onerror = () => rej(new Error('unreadable image'))
      i.src = url
    })
    const width = img.naturalWidth
    const height = img.naturalHeight
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas unavailable')
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/png')
    return { attachment: { mime: 'image/png', dataBase64: dataUrl.slice(dataUrl.indexOf(',') + 1) }, width, height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

interface Approval {
  id: string
  toolCallId: string
  name: string
  args: string
  category: string
  convId: string
}

const api = window.api

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [convs, setConvs] = useState<ConversationMeta[]>([])
  const [conv, setConv] = useState<Conversation | null>(null)
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState('')
  const [busySince, setBusySince] = useState<number | null>(null)
  const [, setBusyTick] = useState(0)
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set())
  const setBusyFor = (id: string, on: boolean) =>
    setBusyIds((s) => {
      const n = new Set(s)
      on ? n.add(id) : n.delete(id)
      return n
    })
  const [error, setError] = useState('')
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [models, setModels] = useState<string[]>([])
  const [showSettings, setShowSettings] = useState(false)
  const [selProject, setSelProject] = useState<string | null>(null) // null = All chats
  const [query, setQuery] = useState('')
  const [closedFolders, setClosedFolders] = useState<Set<string>>(new Set())
  const toggleFolder = (id: string) =>
    setClosedFolders((s) => {
      const n = new Set(s)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })
  const [mcp, setMcp] = useState<McpStatus[]>([])
  const [usage, setUsage] = useState<UsageReport | null>(null)
  const [compacting, setCompacting] = useState(false)
  // Images pasted or dropped into the composer, waiting to ride along with
  // the next send.
  const [pending, setPending] = useState<ImageAttachment[]>([])
  // Documents (PDF / Word / Excel / PowerPoint / text) dropped or pasted
  // alongside the images; `reading` counts extractions in flight.
  const [pendingDocs, setPendingDocs] = useState<DocAttachment[]>([])
  const [reading, setReading] = useState(0)
  const [imgError, setImgError] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const convRef = useRef<Conversation | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  convRef.current = conv

  const [sideWidth, setSideWidth] = useState<number>(() => {
    const n = Number(localStorage.getItem('sumi.sideWidth'))
    return Number.isFinite(n) && n >= 200 && n <= 480 ? n : 256
  })
  const [ctxMenu, setCtxMenu] = useState<{ id: string; title: string; x: number; y: number } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const commitRename = async (id: string) => {
    const next = editTitle.trim()
    setEditingId(null)
    if (!next) return
    await api.renameConv(id, next)
    setConvs((list) => list.map((c) => (c.id === id ? { ...c, title: next } : c)))
    setConv((c) => (c && c.id === id ? { ...c, title: next } : c))
  }
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sideWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.min(480, Math.max(200, startW + ev.clientX - startX))
      setSideWidth(next)
      localStorage.setItem('sumi.sideWidth', String(next))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const refreshList = () => api.listConvs().then(setConvs)
  const loadUsage = () =>
    api
      .usageGet()
      .then(setUsage)
      .catch(() => {})

  useEffect(() => {
    api.getSettings().then(setSettings)
    loadUsage()
    const t = [1500, 6000, 22000].map((ms) => setTimeout(() => api.mcpStatus().then(setMcp), ms))
    api.mcpStatus().then(setMcp)
    refreshList()
    return api.onEvent((e: ChatEvent) => {
      const cur = e.convId === convRef.current?.id
      if (e.type === 'approval') setApprovals((a) => [...a, e])
      else if (e.type === 'error') {
        setBusyFor(e.convId, false)
        setApprovals((a) => a.filter((x) => x.convId !== e.convId))
        if (cur) {
          setError(e.error)
          setStreaming('')
        }
      } else if (e.type === 'done') {
        setBusyFor(e.convId, false)
        setApprovals((a) => a.filter((x) => x.convId !== e.convId))
        refreshList()
        loadUsage()
      } else if (e.type === 'compacted') {
        // Auto-compaction folded older messages into a summary — re-read the
        // conversation so the divider and context meter reflect it.
        if (cur) void api.getConv(e.convId).then((c) => c && setConv(c))
      } else if (!cur) return
      else if (e.type === 'delta') setStreaming((s) => s + e.text)
      else if (e.type === 'message') {
        setStreaming('')
        setConv((c) => (c ? { ...c, messages: [...c.messages, e.message] } : c))
      }
    })
  }, [])

  useEffect(() => {
    if (!settings) return
    void api.listModels(settings.activeProviderId).then(setModels).catch(() => setModels([]))
    loadUsage()
  }, [settings?.activeProviderId, settings?.providers])

  useEffect(() => {
    const t = setInterval(loadUsage, 5 * 60_000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [ctxMenu])

  useEffect(() => {
    stickToBottomRef.current = true
  }, [conv?.id])

  useEffect(() => {
    if (!stickToBottomRef.current) return
    const el = chatRef.current
    if (!el) return
    const id = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight
    })
    return () => cancelAnimationFrame(id)
  }, [conv?.id, conv?.messages.length, streaming, approvals.length])

  // Elapsed clock for the floating working pill. Must live with the other
  // effects, above the settings early-return, or React's hook order breaks.
  const curBusy = !!conv && busyIds.has(conv.id)
  useEffect(() => {
    if (!curBusy) {
      setBusySince(null)
      return
    }
    setBusySince((t) => t ?? Date.now())
    const iv = setInterval(() => setBusyTick((x) => x + 1), 1000)
    return () => clearInterval(iv)
  }, [curBusy])

  // A file dropped anywhere outside the chat pane must never navigate
  // the window (Electron's default is to open the dropped file). Only
  // file-carrying drags are intercepted, so ordinary text drags keep
  // their native behavior.
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault()
    }
    window.addEventListener('dragover', guard)
    window.addEventListener('drop', guard)
    return () => {
      window.removeEventListener('dragover', guard)
      window.removeEventListener('drop', guard)
    }
  }, [])

  if (!settings) return null

  const open = async (id: string) => {
    setError('')
    setStreaming('')
    setConv(await api.getConv(id))
  }
  const newChat = async () => {
    const c = await api.newConv(selProject ?? undefined)
    setConv(c)
    setStreaming('')
    setError('')
    refreshList()
  }
  const addProject = async () => {
    const dir = await api.projectsPickDir()
    if (!dir) return
    const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir
    const p = await api.projectsAdd(name, dir)
    api.getSettings().then(setSettings)
    setSelProject(p.id)
  }
  const removeProject = async (id: string) => {
    await api.projectsRemove(id)
    if (selProject === id) setSelProject(null)
    api.getSettings().then(setSettings)
  }
  const del = async (id: string) => {
    await api.deleteConv(id)
    if (conv?.id === id) setConv(null)
    refreshList()
  }
  const patch = (p: Partial<Settings>) => {
    const s = { ...settings, ...p }
    setSettings(s)
    api.setSettings(s).then(setMcp)
  }

  // Gather every file a paste/drop offers. Declared types are NOT
  // trusted: Electron can report a screenshot PNG item with an empty
  // type, and macOS clipboards may carry TIFF only. Every kind==='file'
  // item plus every entry of .files is a candidate; the bytes decide
  // what it really is (addImages sniffs magic numbers). Deduped because
  // the same file often shows up in both lists.
  const collectFiles = (dt: DataTransfer): File[] => {
    const out: File[] = []
    const seen = new Set<string>()
    const take = (f: File | null) => {
      if (!f) return
      const key = `${f.name}|${f.size}|${f.lastModified}`
      if (seen.has(key)) return
      seen.add(key)
      out.push(f)
    }
    for (const it of Array.from(dt.items)) if (it.kind === 'file') take(it.getAsFile())
    for (const f of Array.from(dt.files)) take(f)
    return out
  }

  // Synchronous "could this be an image?" for the preventDefault decision
  // in onPaste (the real classification needs the bytes, which is async):
  // a declared image type, an image file extension, or an undeclared type
  // (clipboard images frequently declare nothing at all).
  const maybeImage = (f: File): boolean =>
    f.type.startsWith('image/') || IMAGE_EXT_RE.test(f.name) || (f.type === '' && !/\.[a-z0-9]{2,5}$/i.test(f.name))

  // Turn candidate files into attachments. Each candidate's bytes are
  // sniffed for a real image signature (declared type / extension are
  // only supporting evidence). Browser-decodable formats go first; each
  // image is decoded on the canvas path, and anything that defeats the
  // canvas (TIFF, HEIC, …) is rescued by the main process's nativeImage
  // conversion.
  //
  // One copied picture arrives as several candidates (the same file via
  // both DataTransfer lists; a macOS screenshot as PNG + TIFF twins with
  // different bytes), so the batch is deduped before anything attaches:
  // byte-identical repeats drop by content hash, and — paste only —
  // later candidates whose source dimensions match an attached one drop
  // as format twins (see dedupeDecisions in @shared/imaging). Dropped
  // duplicates are NOT failures: if image candidates were present but
  // none could be attached, that is reported — never silently dropped.
  const addImages = async (files: File[], source: 'paste' | 'drop') => {
    if (!files.length) return
    interface Cand {
      file: File
      bytes: Uint8Array
      label: string
      hash: string
    }
    const seenLabels: string[] = []
    const decodable: Cand[] = []
    const rest: Cand[] = []
    const seenHashes = new Set<string>()
    for (const f of files) {
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(await f.arrayBuffer())
      } catch {
        continue
      }
      const sniffed = sniffImageMime(bytes)
      if (!sniffed && !f.type.startsWith('image/') && !IMAGE_EXT_RE.test(f.name)) continue // not an image candidate
      const label = sniffed ?? (f.type || 'unknown')
      seenLabels.push(label)
      // Content-hash gate: byte-identical repeats within the batch are
      // the same picture offered twice — collect each byte stream once.
      const hash = hashBytes(bytes)
      if (seenHashes.has(hash)) continue
      seenHashes.add(hash)
      const cand: Cand = { file: f, bytes, label, hash }
      if (BROWSER_DECODABLE_MIMES.includes(sniffed ?? f.type)) decodable.push(cand)
      else rest.push(cand)
    }
    if (!seenLabels.length) return // nothing image-like: behave exactly as before
    const ordered = [...decodable, ...rest]
    const room = MAX_IMAGES - pending.length
    if (room <= 0) return
    // Decode one candidate: canvas first, nativeImage rescue second.
    // Returns the attachment plus SOURCE dimensions (pre-downscale).
    const decode = async (c: Cand): Promise<DecodedImage | null> => {
      try {
        return await fileToAttachment(c.file)
      } catch {
        // Canvas couldn't decode it — let the OS codecs try.
      }
      try {
        const r = await api.imagesNormalize(c.bytes)
        if (r.ok && r.attachment)
          return { attachment: r.attachment, width: r.width ?? 0, height: r.height ?? 0 }
      } catch {
        // IPC failure counts as a failed candidate; reported below.
      }
      return null
    }
    const decoded: (DecodedImage & { hash: string })[] = []
    for (const c of ordered) {
      // Decisions over a prefix never change as candidates arrive, so
      // once this batch already holds `room` surviving images, stop.
      if (dedupeDecisions(decoded, source).filter((m) => m === 'keep').length >= room) break
      const d = await decode(c)
      if (d) decoded.push({ ...d, hash: c.hash })
    }
    const marks = dedupeDecisions(decoded, source)
    const out = decoded
      .filter((_, i) => marks[i] === 'keep')
      .slice(0, room)
      .map((d) => d.attachment)
    if (out.length) {
      setPending((p) => [...p, ...out].slice(0, MAX_IMAGES))
      setImgError('')
    } else {
      const saw = [...new Set(seenLabels)].join(', ')
      setImgError(
        `Couldn't read the ${source === 'paste' ? 'pasted' : 'dropped'} image (saw: ${saw}) — try copying it as PNG, or drag the file onto the box.`
      )
    }
  }

  // Turn document candidates into attachments. Text files are decoded
  // and capped right here; everything else goes to the main process
  // (files:extract) which pulls the text out of the PDF/Office package.
  // PDFs up to 10 MB also keep their bytes so OpenRouter/OpenAI can read
  // the original file natively. Failures are never silent: each one is
  // appended to `problems` and lands on the error line under the
  // composer, naming the file.
  const addDocs = async (items: { file: File; kind: DocKind }[], problems: string[]) => {
    let slots = MAX_DOCS - pendingDocs.length
    const accepted: DocAttachment[] = []
    for (const { file, kind } of items) {
      const label = file.name || 'a file'
      if (slots <= 0) {
        problems.push(`${label} — skipped: at most ${MAX_DOCS} documents per message`)
        continue
      }
      setReading((r) => r + 1)
      try {
        const buf = await file.arrayBuffer()
        if (kind === 'text') {
          const { text, truncated } = capDocText(new TextDecoder().decode(buf))
          if (!text.trim()) {
            problems.push(`${label} — no readable text`)
            continue
          }
          accepted.push({
            name: label,
            mime: file.type || 'text/plain',
            kind,
            size: file.size,
            text,
            ...(truncated ? { truncated } : {})
          })
        } else {
          const dataBase64 = bytesToBase64(buf)
          const r = await api.extractFile(label, kind, dataBase64)
          if (!r.ok || r.text === undefined) {
            problems.push(`${label} — ${r.error ?? 'could not be read'}`)
            continue
          }
          accepted.push({
            name: label,
            mime: file.type || 'application/octet-stream',
            kind,
            size: file.size,
            text: r.text,
            ...(r.pages ? { pages: r.pages } : {}),
            ...(r.truncated ? { truncated: true } : {}),
            ...(kind === 'pdf' && file.size <= MAX_NATIVE_PDF_BYTES ? { dataBase64 } : {})
          })
        }
        slots--
      } catch (e: any) {
        problems.push(`${label} — ${e?.message ?? 'could not be read'}`)
      } finally {
        setReading((r) => r - 1)
      }
    }
    if (accepted.length) setPendingDocs((d) => [...d, ...accepted].slice(0, MAX_DOCS))
  }

  // The one intake for pasted/dropped files. The first bytes decide the
  // route: anything sniffing as an image takes the existing image flow
  // (unchanged, batch semantics included); anything classifying as a
  // supported document takes the doc flow; a declared image the sniffer
  // doesn't know still gets its chance on the image path; the rest are
  // named on the error line instead of vanishing silently.
  const addFiles = async (files: File[], source: 'paste' | 'drop') => {
    if (!files.length) return
    const imageFiles: File[] = []
    const docItems: { file: File; kind: DocKind }[] = []
    const problems: string[] = []
    for (const f of files) {
      let head: Uint8Array | null = null
      try {
        head = new Uint8Array(await f.slice(0, 16).arrayBuffer())
      } catch {
        head = null
      }
      if (head && sniffImageMime(head)) {
        imageFiles.push(f)
        continue
      }
      const kind = classifyDoc(f.name, f.type)
      if (kind) docItems.push({ file: f, kind })
      else if (f.type.startsWith('image/') || IMAGE_EXT_RE.test(f.name)) imageFiles.push(f)
      else problems.push(`${f.name || 'a file'} — unsupported file type`)
    }
    if (imageFiles.length) await addImages(imageFiles, source)
    if (docItems.length) await addDocs(docItems, problems)
    if (problems.length) setImgError((prev) => [prev, ...problems].filter(Boolean).join('\n'))
  }

  // Paste: pull image/document parts out of the clipboard into the
  // attachment strip. When the clipboard carries text AND an attachment,
  // the text paste proceeds normally (no preventDefault) and the
  // attachment is taken alongside; with an attachment alone, the default
  // is swallowed so no file name/path text leaks into the composer. A
  // paste with no attachment candidates is left entirely to the default
  // text handling.
  const onPaste = (e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const cd = e.clipboardData
    if (!cd) return
    let hasText = false
    for (const it of Array.from(cd.items)) if (it.type === 'text/plain') hasText = true
    const files = collectFiles(cd).filter((f) => maybeImage(f) || classifyDoc(f.name, f.type))
    if (!files.length) return
    if (!hasText) e.preventDefault()
    void addFiles(files, 'paste')
  }

  const onDrop = (e: ReactDragEvent) => {
    const files = collectFiles(e.dataTransfer)
    setDragOver(false)
    if (!files.length) return // not a file drop (e.g. dragged text): keep the native default
    e.preventDefault()
    void addFiles(files, 'drop')
  }

  const send = async () => {
    const text = input.trim()
    if ((!text && !pending.length && !pendingDocs.length) || busy || reading > 0) return
    let c = conv
    if (!c) c = await api.newConv(selProject ?? undefined)
    const attachments = pending.length ? pending : undefined
    const files = pendingDocs.length ? pendingDocs : undefined
    const withUser: Conversation = {
      ...c,
      title: c.messages.length
        ? c.title
        : text.slice(0, 48) || (files ? `File: ${files[0].name}` : 'Image message'),
      messages: [
        ...c.messages,
        { role: 'user', content: text, ...(attachments ? { attachments } : {}), ...(files ? { files } : {}) }
      ]
    }
    setConv(withUser)
    stickToBottomRef.current = true
    setInput('')
    setPending([])
    setPendingDocs([])
    setError('')
    setBusyFor(c.id, true)
    api.send({ convId: c.id, text, providerId: settings.activeProviderId, model: settings.model, attachments, files })
  }

  const answer = (a: Approval, allow: boolean) => {
    api.respond(a.id, allow)
    setApprovals((x) => x.filter((y) => y.id !== a.id))
  }

  const compactNow = async () => {
    if (!conv || compacting) return
    setCompacting(true)
    try {
      const r = await api.compactChat(conv.id)
      if (r.compacted) {
        const fresh = await api.getConv(conv.id)
        if (fresh) setConv(fresh)
        refreshList()
      }
    } catch {
    } finally {
      setCompacting(false)
    }
  }

  const insertAtCursor = (text: string) => {
    const ta = inputRef.current
    // The textarea's live value is the source of truth (state may lag a
    // render behind what the user typed while recording).
    const cur = ta?.value ?? input
    const start = ta?.selectionStart ?? cur.length
    const end = ta?.selectionEnd ?? cur.length
    const before = cur.slice(0, start)
    const sep = before && !/\s$/.test(before) ? ' ' : ''
    setInput(before + sep + text + cur.slice(end))
    const pos = (before + sep + text).length
    requestAnimationFrame(() => {
      ta?.focus()
      ta?.setSelectionRange(pos, pos)
    })
  }

  const convRow = (c: ConversationMeta, nested: boolean, showTag: boolean) => {
    const tag =
      showTag && c.projectId ? settings.projects?.find((p) => p.id === c.projectId)?.name : undefined
    return (
      <div
        key={c.id}
        className={'conv' + (nested ? ' nested' : '') + (conv?.id === c.id ? ' active' : '')}
        title={c.title}
        onClick={() => editingId !== c.id && open(c.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          setCtxMenu({ id: c.id, title: c.title, x: e.clientX, y: e.clientY })
        }}
      >
        {editingId === c.id ? (
          <input
            className="conv-edit"
            autoFocus
            value={editTitle}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setEditTitle(e.target.value)}
            onBlur={() => void commitRename(c.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void commitRename(c.id)
              } else if (e.key === 'Escape') {
                setEditingId(null)
              }
            }}
          />
        ) : (
          <span>{c.title}</span>
        )}
        {tag && editingId !== c.id && <span className="ptag">{tag}</span>}
        {editingId !== c.id && (
          <button
            className="x"
            title="Delete"
            onClick={(e) => {
              e.stopPropagation()
              del(c.id)
            }}
          >
            ×
          </button>
        )}
      </div>
    )
  }
  const matchQ = (c: ConversationMeta) => !query || c.title.toLowerCase().includes(query.toLowerCase())

  const busy = !!conv && busyIds.has(conv.id)
  const myApprovals = approvals.filter((a) => a.convId === conv?.id)
  const msgs = conv?.messages ?? []


  // Context meter: the same chars/4 estimate the main process uses, over
  // what will actually be sent — the compaction summary (if any) plus the
  // messages not folded into it.
  const upTo = conv?.summaryUpTo ?? 0
  const unsummarized = msgs.length - upTo
  const estTok = (s: string) => Math.ceil(s.length / 4)
  const ctxTokens =
    (conv?.summary ? estTok(conv.summary) : 0) +
    msgs
      .slice(upTo)
      .reduce(
        (n, m) =>
          n +
          estTok(typeof m.content === 'string' ? m.content : '') +
          (m.files ?? []).reduce((k, d) => k + estTok(d.text), 0) +
          (m.tool_calls ?? []).reduce((k, tc) => k + estTok(tc.function.arguments), 0),
        0
      )
  const ctxLabel = ctxTokens >= 1000 ? `~${(ctxTokens / 1000).toFixed(ctxTokens >= 10_000 ? 0 : 1)}K` : `~${ctxTokens}`
  const results = new Map<string, ChatMessage>()
  msgs.forEach((m) => m.tool_call_id && results.set(m.tool_call_id, m))

  // Floating working pill (0.9.4): what the model is doing right now.
  const lastAssistant = [...msgs].reverse().find((mm) => mm.role === 'assistant')
  const runningTool = lastAssistant?.tool_calls?.find((tc) => !results.has(tc.id))
  const pillState = myApprovals.length > 0 ? 'wait' : runningTool ? 'run' : streaming ? 'answer' : 'think'
  const pillLabel =
    pillState === 'wait'
      ? 'Waiting for your approval'
      : pillState === 'run'
        ? `Running ${runningTool!.function.name}`
        : pillState === 'answer'
          ? 'Answering'
          : 'Thinking'
  const pillSecs = busySince ? Math.max(0, Math.floor((Date.now() - busySince) / 1000)) : 0
  const pillTime = `${Math.floor(pillSecs / 60)}:${String(pillSecs % 60).padStart(2, '0')}`

  const activeProvider = settings.providers.find((p) => p.id === settings.activeProviderId)
  const usageSrc =
    !usage || !activeProvider
      ? undefined
      : activeProvider.kind === 'claude-sub'
        ? usage.claude
        : activeProvider.kind === 'chatgpt-sub'
          ? usage.chatgpt
          : activeProvider.baseUrl.includes('openrouter.ai') || activeProvider.id === 'openrouter'
            ? usage.openrouter
            : undefined
  const usageName =
    activeProvider?.kind === 'claude-sub'
      ? 'Claude plan'
      : activeProvider?.kind === 'chatgpt-sub'
        ? 'ChatGPT plan'
        : 'OpenRouter'
  const usageText =
    usageSrc?.ok && usageSrc.lines.length
      ? `${usageName}: ${usageSrc.lines
          .slice(0, 2)
          .map((l) => `${l.label} ${l.value}`)
          .join(' · ')}`
      : ''

  return (
    <div className="app" style={{ '--side-w': `${sideWidth}px` } as CSSProperties}>
      <aside className="side">
        <div className="brandrow">
          <div className="badge">
            <img src={logo} alt="Sumi" />
          </div>
          <div>
            <h1 className="brand">Sumi</h1>
            <p className="eyebrow">Chat · Tools · Agents</p>
          </div>
        </div>
        <input
          className="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search chats…"
        />
        <button className="btn primary" onClick={newChat}>
          + New chat
        </button>
        <div className="convs">
          <div className="projects">
            <div className="proj-head">
              <span>Projects</span>
              <button className="proj-add" title="New project" onClick={addProject}>
                + New
              </button>
            </div>
            <div className={'proj' + (selProject === null ? ' active' : '')} onClick={() => setSelProject(null)}>
              <span className="chev">{selProject === null ? '▾' : '▸'}</span>
              <span className="fname">All chats</span>
            </div>
            {selProject === null && convs.filter(matchQ).map((c) => convRow(c, true, true))}
            {(settings.projects ?? []).map((p) => {
              const isSel = selProject === p.id
              // Open state is the folder's own toggle (row click or chevron);
              // selection no longer forces it open, so a selected folder can
              // be folded up to clean up the sidebar.
              const isOpen = !closedFolders.has(p.id)
              return (
                <Fragment key={p.id}>
                  <div
                    className={'proj' + (isSel ? ' active' : '')}
                    title={p.path}
                    onClick={() => {
                      setSelProject(p.id)
                      toggleFolder(p.id)
                    }}
                  >
                    <span
                      className="chev"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleFolder(p.id)
                      }}
                    >
                      {isOpen ? '▾' : '▸'}
                    </span>
                    <FolderIcon open={isOpen} />
                    <span className="fname">{p.name}</span>
                    <button
                      className="x"
                      title="Remove project (folder is not touched)"
                      onClick={(e) => {
                        e.stopPropagation()
                        removeProject(p.id)
                      }}
                    >
                      ×
                    </button>
                  </div>
                  {isOpen && (
                    <div className="proj-chats">
                      {convs
                        .filter((c) => c.projectId === p.id)
                        .filter(matchQ)
                        .map((c) => convRow(c, true, false))}
                    </div>
                  )}
                </Fragment>
              )
            })}
          </div>
        </div>
        <p className="brand-note">
          <i className={mcp.some((m) => !m.ok) ? 'bad' : ''} />
          {mcp.length ? `${mcp.filter((m) => m.ok).length}/${mcp.length} MCP servers` : 'No MCP servers'}
        </p>
        {usageText && (
          <p className="usage-line" title="Open Settings" onClick={() => setShowSettings(true)}>
            {usageText}
          </p>
        )}
        <button className="btn" onClick={() => setShowSettings(true)}>
          Settings
        </button>
        <div
          className="side-resizer"
          title="Drag to resize sidebar (double-click to reset)"
          onMouseDown={startResize}
          onDoubleClick={() => {
            setSideWidth(256)
            localStorage.setItem('sumi.sideWidth', '256')
          }}
        />
      </aside>

      <main
        className={'main' + (dragOver ? ' dragover' : '')}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes('Files')) {
            e.preventDefault()
            setDragOver(true)
          }
        }}
        onDragLeave={(e) => {
          // dragleave fires when entering child elements too — only a
          // leave whose destination is outside the pane ends the drag.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
        }}
        onDrop={onDrop}
      >
        {dragOver && <div className="drop-overlay">Drop files to attach</div>}
        <header className="top">
          <span className="cwd" title="Working directory">
            {settings.workingDir}
          </span>
          {conv && (
            <div className="top-right">
              <span className="ctx" title="Estimated context sent to the model: the compaction summary (if any) plus the messages after it">
                context {ctxLabel} tokens
              </span>
              <button
                className="btn ctx-btn"
                disabled={busy || compacting || unsummarized < 16}
                title="Summarize the older messages into a compact summary to shrink the context. The full history stays saved."
                onClick={compactNow}
              >
                {compacting ? 'Compacting…' : 'Compact'}
              </button>
            </div>
          )}
        </header>

        <div
          className="chat"
          ref={chatRef}
          onScroll={() => {
            const el = chatRef.current
            if (el) stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140
          }}
        >
          {msgs.length === 0 && !busy && (
            <div className="hero">
              <span className="kicker">SUMI</span>
              <h2>
                Ask. Run. <span className="grad">Get it done.</span>
              </h2>
              <p className="lede">
                Bring your own model: Claude or ChatGPT on your subscription, any model on OpenRouter, or a local one.
                Sumi fits it with tools, projects, and memory—reading files, running commands, reaching servers over SSH,
                SMB, and Tailscale—and asks before anything risky.
              </p>
              <div className="pills">
                <span>Subscriptions</span>
                <span>Projects</span>
                <span>Memory</span>
                <span>Tool approvals</span>
                <span>MCP</span>
              </div>
            </div>
          )}
          {msgs.map((m, i) => (
            <Fragment key={i}>
              {upTo > 0 && i === upTo && (
                <div className="compact-divider">Earlier context compacted into a summary — full history still saved</div>
              )}
              {m.role === 'user' ? (
                <div className="msg user">
                  {m.content}
                  {!!m.attachments?.length && (
                    <div className="msg-imgs">
                      {m.attachments.map((a, j) => (
                        <img key={j} src={`data:${a.mime};base64,${a.dataBase64}`} alt="attached image" />
                      ))}
                    </div>
                  )}
                  {!!m.files?.length && (
                    <div className="msg-files">
                      {m.files.map((d, j) => (
                        <DocChip key={j} d={d} />
                      ))}
                    </div>
                  )}
                </div>
              ) : m.role === 'assistant' ? (
                <div className="msg bot">
                  {m.content && <Markdown remarkPlugins={[remarkGfm]}>{m.content}</Markdown>}
                  {(() => {
                    // run_command calls collapse into ONE plain line per
                    // message ("▸ run_command ✓ · 2 runs"), expandable to
                    // the individual runs. Other tools keep their own line.
                    type TC = NonNullable<ChatMessage['tool_calls']>[number]
                    const groups: { name: string; calls: TC[] }[] = []
                    for (const tc of m.tool_calls ?? []) {
                      if (tc.function.name === 'run_command') {
                        let g = groups.find((x) => x.name === 'run_command')
                        if (!g) {
                          g = { name: 'run_command', calls: [] }
                          groups.push(g)
                        }
                        g.calls.push(tc)
                      } else {
                        groups.push({ name: tc.function.name, calls: [tc] })
                      }
                    }
                    return groups.map((g) => {
                      const pends = g.calls.map((tc) => myApprovals.find((a) => a.toolCallId === tc.id))
                      const anyPend = pends.some(Boolean)
                      const allDone = g.calls.every((tc) => results.has(tc.id))
                      const status = anyPend ? '⏸ waiting' : allDone ? '✓' : '…'
                      const label =
                        g.calls.length > 1 ? `${g.name} ${status} · ${g.calls.length} runs` : `${g.name} ${status}`
                      return (
                        <details key={g.calls[0].id} className="tool" open={anyPend}>
                          <summary>
                            ▸ <b>{label}</b>
                          </summary>
                          {g.calls.map((tc, j) => {
                            const r = results.get(tc.id)
                            const pend = pends[j]
                            return (
                              <Fragment key={tc.id}>
                                <pre>{tc.function.arguments}</pre>
                                {r && <pre className="out">{r.content}</pre>}
                                {pend && (
                                  <div className="approve">
                                    <span>Allow this {pend.category} action?</span>
                                    <button className="btn primary" onClick={() => answer(pend, true)}>Allow</button>
                                    <button className="btn" onClick={() => answer(pend, false)}>Deny</button>
                                  </div>
                                )}
                              </Fragment>
                            )
                          })}
                        </details>
                      )
                    })
                  })()}
                </div>
              ) : null}
            </Fragment>
          ))}
          {streaming && (
            <div className="msg bot">
              <div className="streamtext">{streaming}</div>
            </div>
          )}
          {error && <div className="err">{error}</div>}
          <div ref={endRef} />
        </div>

        {busy && (
          <div className="workpill">
            <span className={`wp-dot ${pillState}`} />
            <span>
              {pillLabel} · {pillTime}
            </span>
          </div>
        )}
        <footer className="composer-area">
          {(pending.length > 0 || pendingDocs.length > 0 || reading > 0) && (
            <div className="attach-strip">
              {pending.map((a, i) => (
                <div className="attach-thumb" key={i}>
                  <img src={`data:${a.mime};base64,${a.dataBase64}`} alt="pending attachment" />
                  <button
                    className="x"
                    title="Remove image"
                    onClick={() => setPending((p) => p.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              ))}
              {pendingDocs.map((d, i) => (
                <DocChip
                  key={`doc-${i}`}
                  d={d}
                  onRemove={() => setPendingDocs((p) => p.filter((_, j) => j !== i))}
                />
              ))}
              {reading > 0 && <span className="doc-meta reading">Reading {reading} file{reading > 1 ? 's' : ''}…</span>}
            </div>
          )}
          <div className="composer">
            <textarea
              ref={inputRef}
              value={input}
              placeholder={api.mobile ? 'Message Sumi…' : 'Message Sumi…  (Enter to send, Shift+Enter for newline)'}
              onChange={(e) => setInput(e.target.value)}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !api.mobile) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <div className="composer-bar">
              <div className="composer-pickers">
                <select value={settings.activeProviderId} onChange={(e) => patch({ activeProviderId: e.target.value })}>
                  {settings.providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {(() => {
                  const enabled = settings.enabledModels?.[settings.activeProviderId] ?? []
                  return enabled.length ? (
                    <select className="model" value={settings.model} onChange={(e) => patch({ model: e.target.value })}>
                      {!enabled.includes(settings.model) && <option value={settings.model}>{settings.model}</option>}
                      {enabled.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  ) : (
                    <>
                      <input className="model" list="models" value={settings.model} placeholder="model id"
                        onChange={(e) => patch({ model: e.target.value })} />
                      <datalist id="models">
                        {models.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </>
                  )
                })()}
              </div>
              <div className="composer-actions">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.json"
                  onChange={(e) => {
                    const fl = Array.from(e.target.files ?? [])
                    e.target.value = ''
                    void addFiles(fl, 'drop')
                  }}
                />
                <button className="btn attach" title="Attach images or documents" onClick={() => fileInputRef.current?.click()}>
                  Attach
                </button>
                {busy ? (
                  <button className="btn" onClick={() => conv && api.stop(conv.id)}>■ Stop</button>
                ) : (
                  <button
                    className="btn primary"
                    onClick={send}
                    disabled={reading > 0}
                    title={reading > 0 ? 'Reading attached files…' : undefined}
                  >
                    Send
                  </button>
                )}
              </div>
            </div>
          </div>
          {imgError && <div className="voice-err">{imgError}</div>}
        </footer>
      </main>

      {ctxMenu && (
        <div
          className="ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              setEditingId(ctxMenu.id)
              setEditTitle(ctxMenu.title)
              setCtxMenu(null)
            }}
          >
            Rename
          </button>
          <button
            className="danger"
            onClick={() => {
              const id = ctxMenu.id
              setCtxMenu(null)
              del(id)
            }}
          >
            Delete
          </button>
        </div>
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          mcp={mcp}
          onClose={() => setShowSettings(false)}
          onSave={(s) => {
            setSettings(s)
            api.setSettings(s).then(setMcp)
            setShowSettings(false)
          }}
        />
      )}
    </div>
  )
}
