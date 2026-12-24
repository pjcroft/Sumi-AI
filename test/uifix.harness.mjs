// Wiring checks for the 0.9.4 UI fixes (App.tsx / styles.css source level):
// the floating working pill, the plain tool lines, plain-text streaming,
// and the calmer auto-scroll. The renderer has no DOM test rig; these assert
// the shipped pieces are actually present and connected.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const app = readFileSync(join(root, 'src/renderer/App.tsx'), 'utf8')
const css = readFileSync(join(root, 'src/renderer/styles.css'), 'utf8')

let pass = 0, fail = 0
const check = (name, ok) => { if (ok) { pass++; console.log('  ok -', name) } else { fail++; console.log('  FAIL -', name) } }

check('working pill renders while busy', app.includes('{busy && (') && app.includes('className="workpill"'))
check('pill label derives from approvals / running tool / streaming', app.includes("pillState === 'wait'") && app.includes('Running ${runningTool!.function.name}') && app.includes("'Answering'") && app.includes("'Thinking'"))
check('pill elapsed clock ticks while busy', app.includes('setBusyTick') && app.includes('busySince'))
check('pill styles ship with a pulsing dot', css.includes('.workpill{') && css.includes('@keyframes wpulse'))
check('busy timer effect runs before the settings early-return (hook order)', app.indexOf('setInterval(() => setBusyTick') > -1 && app.indexOf('setInterval(() => setBusyTick') < app.indexOf('if (!settings) return null'))
check('streaming renders as plain text, not markdown', app.includes('<div className="streamtext">{streaming}</div>') && css.includes('.streamtext{white-space:pre-wrap'))
check('auto-scroll follows streaming when pinned to bottom without yanking', app.includes('stickToBottomRef') && app.includes('requestAnimationFrame') && app.includes('chatRef'))
check('tool entries are plain lines with no coloured box (0.9.5)', css.includes('.tool{background:transparent') && app.includes("· ${g.calls.length} runs"))
check('project rows carry a real SVG folder icon, open/closed by state (0.9.6)', app.includes('function FolderIcon') && app.includes('<svg className="ficon"') && app.includes('<FolderIcon open={isOpen} />'))
check('nested chats sit under a guide line, clearly inside their folder (0.9.6)', app.includes('className="proj-chats"') && css.includes('.proj-chats{') && css.includes('border-left:1px solid var(--side-line)') && css.includes('margin-left:22px'))
check('no highlighter/accent bar on selected sidebar rows (0.9.6)', !css.includes('.proj.active{box-shadow') && !css.includes('.conv.active{box-shadow') && !/inset 2px 0 0/.test(css))
check('03B glassy layout ships with 4 earth palettes in light and dark modes', ['moss-cedar', 'stone-terracotta', 'sand-brass', 'slate-indigo'].every((p) => css.includes(`[data-theme="dark"][data-palette="${p}"]`) && css.includes(`[data-theme="light"][data-palette="${p}"]`)) && css.includes('.edge-handle{') && css.includes('.wb{'))
check('chat column is cleanly capped inside the glass pane', css.includes('--col:min(800px,100%)'))
check('collapsible right diff pane toggles via edge handle and Cmd+\\', app.includes('sumi.diffOpen') && app.includes('className="edge-handle glass"') && app.includes("e.key === '\\\\'"))
check('folder row click selects AND toggles open/closed; selection does not force a folder open (0.9.7)', /onClick=\{\(\) => \{\s*setSelProject\(p\.id\)\s*toggleFolder\(p\.id\)\s*\}\}/.test(app) && app.includes('const isOpen = !closedFolders.has(p.id)') && !app.includes('isSel || !closedFolders.has'))

console.log(`\nuifix harness: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
