import * as vscode from 'vscode';
import { Pin, PinTreeProvider, SessionData, SessionItem } from './pinTree';

const SESSION_STATE_KEY = 'codeMarkerSessionsV3';
const OLD_SESSION_STATE_KEY = 'codeMarkerSessions'; // v1/v2 migration key
const DAY = 24 * 60 * 60 * 1000;

// --- Types ---

interface SerializedPin {
	id: string; uri: string; line: number; character: number;
	label: string; parentId?: string; createdAt: number;
}

interface SerializedLineMark { l: number; t: number; }

interface LineMark { line: number; createdAt: number; }

interface SessionRecord {
	id: string; name: string; createdAt: number;
	markedData: Record<string, SerializedLineMark[]>;
	pinsData: SerializedPin[];
}

// --- State ---

let sessions: SessionRecord[] = [];
let activeSessionId: string;

// Single source of truth: uri → Map<line, LineMark>
const marksByUri = new Map<string, Map<number, LineMark>>();

const pins: Pin[] = [];
let pinTreeProvider: PinTreeProvider;
let pinTreeView: vscode.TreeView<Pin | import('./pinTree').SessionItem>;

let decoRecent: vscode.TextEditorDecorationType;
let decoMedium: vscode.TextEditorDecorationType;
let decoOld: vscode.TextEditorDecorationType;
let allDecos: vscode.TextEditorDecorationType[] = [];
let showMarks = true;

// --- Serialize ---

function saveSession() {
	const s = sessions.find(s => s.id === activeSessionId);
	if (!s) { return; }
	const data: Record<string, SerializedLineMark[]> = {};
	for (const [uri, map] of marksByUri) {
		if (map.size === 0) { continue; }
		data[uri] = [...map.values()].map(m => ({ l: m.line, t: m.createdAt }));
	}
	s.markedData = data;
	s.pinsData = pins.map(p => ({ id: p.id, uri: p.uri, line: p.line, character: p.character, label: p.label, parentId: p.parentId, createdAt: p.createdAt }));
	linesCacheDirty = true;
}

function loadSession(s: SessionRecord) {
	marksByUri.clear();
	pins.length = 0;
	for (const [uri, arr] of Object.entries(s.markedData)) {
		const map = new Map<number, LineMark>();
		for (const m of arr) { map.set(m.l, { line: m.l, createdAt: m.t }); }
		marksByUri.set(uri, map);
	}
	for (const p of s.pinsData) { pins.push(p as Pin); }
	activeSessionId = s.id;
	refreshTree();
	statusBarItem.text = `$(bookmark) ${s.name}`;
	for (const editor of vscode.window.visibleTextEditors) { applyDecorations(editor); }
	setTimeout(() => expandActiveSession(), 50);
}

// --- Decoration ---

function ageBucket(ts: number): number {
	const age = Date.now() - ts;
	if (age < 1 * DAY) { return 0; }
	if (age < 7 * DAY) { return 1; }
	return 2;
}

function applyDecorations(editor: vscode.TextEditor) {
	if (!showMarks) {
		for (const d of allDecos) { editor.setDecorations(d, []); }
		return;
	}
	const map = marksByUri.get(editor.document.uri.toString());
	if (!map || map.size === 0) {
		for (const d of allDecos) { editor.setDecorations(d, []); }
		updateCoverage(editor);
		return;
	}
	const buckets: vscode.Range[][] = [[], [], []];
	for (const m of map.values()) {
		if (m.line >= editor.document.lineCount) { continue; }
		const ln = editor.document.lineAt(m.line);
		buckets[ageBucket(m.createdAt)].push(ln.range);
	}
	for (let i = 0; i < 3; i++) { editor.setDecorations(allDecos[i], buckets[i]); }
	updateCoverage(editor);
}

// --- Mark / Clear ---

function markSelection(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	let map = marksByUri.get(uri);
	if (!map) { map = new Map(); marksByUri.set(uri, map); }
	for (const sel of editor.selections) {
		for (let l = sel.start.line; l <= sel.end.line; l++) {
			if (map.has(l)) { continue; }
			if (editor.document.lineAt(l).text.trim() === '') { continue; }
			map.set(l, { line: l, createdAt: Date.now() });
		}
	}
	saveSession();
	persist();
	applyDecorations(editor);
}

function clearSelection(editor: vscode.TextEditor) {
	const map = marksByUri.get(editor.document.uri.toString());
	if (!map || map.size === 0) { vscode.window.showInformationMessage('No marked lines.'); return; }
	let n = 0;
	for (const sel of editor.selections) {
		for (let l = sel.start.line; l <= sel.end.line; l++) { if (map.delete(l)) { n++; } }
	}
	if (n === 0) { vscode.window.showInformationMessage('No marked lines in selection.'); return; }
	if (map.size === 0) { marksByUri.delete(editor.document.uri.toString()); }
	saveSession();
	persist();
	applyDecorations(editor);
}

function clearAllInFile(editor: vscode.TextEditor) {
	if (!marksByUri.has(editor.document.uri.toString())) { vscode.window.showInformationMessage('No marked lines.'); return; }
	marksByUri.delete(editor.document.uri.toString());
	saveSession();
	persist();
	applyDecorations(editor);
	vscode.window.showInformationMessage('All marks cleared.');
}

function goToNextMark(editor: vscode.TextEditor) {
	const map = marksByUri.get(editor.document.uri.toString());
	if (!map) { return; }
	const sorted = [...map.values()].sort((a, b) => a.line - b.line);
	const cur = editor.selection.active.line;
	for (const m of sorted) { if (m.line > cur) { jumpTo(editor, m.line); return; } }
	jumpTo(editor, sorted[0].line);
}

function goToPrevMark(editor: vscode.TextEditor) {
	const map = marksByUri.get(editor.document.uri.toString());
	if (!map) { return; }
	const sorted = [...map.values()].sort((a, b) => a.line - b.line);
	const cur = editor.selection.active.line;
	for (let i = sorted.length - 1; i >= 0; i--) { if (sorted[i].line < cur) { jumpTo(editor, sorted[i].line); return; } }
	jumpTo(editor, sorted[sorted.length - 1].line);
}

function jumpTo(editor: vscode.TextEditor, line: number) {
	editor.selection = new vscode.Selection(line, 0, line, 0);
	editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenter);
}

function toggleMarks() {
	showMarks = !showMarks;
	for (const e of vscode.window.visibleTextEditors) { applyDecorations(e); }
	vscode.window.showInformationMessage(showMarks ? 'Marks shown' : 'Marks hidden');
}

// --- Pin operations ---

function pinLabel(editor: vscode.TextEditor): string {
	if (!editor.selection.isEmpty) { return editor.document.getText(editor.selection).trim().slice(0, 80); }
	const w = editor.document.getWordRangeAtPosition(editor.selection.active);
	if (w) { return editor.document.getText(w).slice(0, 80); }
	const t = editor.document.lineAt(editor.selection.active.line).text.trim();
	return t.slice(0, 80) || `Line ${editor.selection.active.line + 1}`;
}

function addPin(editor: vscode.TextEditor) {
	const pin: Pin = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, uri: editor.document.uri.toString(), line: editor.selection.active.line, character: editor.selection.active.character, label: pinLabel(editor), createdAt: Date.now() };
	pins.push(pin); refreshTree(); saveSession(); persist();
	vscode.window.showInformationMessage(`Pinned: ${pin.label}`);
}

function addPinAsChild(parentPin: Pin, editor: vscode.TextEditor) {
	const pin: Pin = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, uri: editor.document.uri.toString(), line: editor.selection.active.line, character: editor.selection.active.character, label: pinLabel(editor), parentId: parentPin.id, createdAt: Date.now() };
	pins.push(pin); refreshTree(); saveSession(); persist();
	setTimeout(() => pinTreeView.reveal(pin, { expand: true, select: false }), 50);
	vscode.window.showInformationMessage(`Pinned: ${pin.label}`);
}

function removePin(pin: Pin) {
	for (const c of pins.filter(p => p.parentId === pin.id)) { removePin(c); }
	const i = pins.findIndex(p => p.id === pin.id);
	if (i !== -1) { pins.splice(i, 1); }
	refreshTree();
}

async function goToPin(pin: Pin) {
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(pin.uri));
	const editor = await vscode.window.showTextDocument(doc);
	jumpTo(editor, pin.line);
}

// --- Status bar ---

let statusBarItem: vscode.StatusBarItem;
let markedLinesCache = 0;
let linesCacheDirty = true;

function updateCoverage(editor: vscode.TextEditor | undefined) {
	if (!editor || editor.document.uri.scheme !== 'file' || !showMarks) { return; }
	if (linesCacheDirty) {
		let lines = 0;
		const s = sessions.find(s => s.id === activeSessionId);
		if (s) { for (const [, arr] of Object.entries(s.markedData)) { lines += arr.length; } }
		markedLinesCache = lines;
		linesCacheDirty = false;
	}
	const map = marksByUri.get(editor.document.uri.toString());
	const fileLines = map ? map.size : 0;
	const total = editor.document.lineCount;
	const pct = total > 0 ? Math.min(100, Math.round((fileLines / total) * 100)) : 0;
	const name = sessions.find(s => s.id === activeSessionId)?.name ?? 'Default';
	statusBarItem.text = `$(bookmark) ${name} | ${markedLinesCache}L | ${pct}%`;
	statusBarItem.tooltip = `${fileLines} / ${total} lines marked`;
	statusBarItem.show();
}

// --- Session ---

function refreshTree() {
	pinTreeProvider.setData(sessions.map(s => ({ id: s.id, name: s.name, createdAt: s.createdAt })), pins, activeSessionId);
}

async function expandActiveSession() {
	const si = pinTreeProvider.sessionItems().find(s => s.session.id === activeSessionId);
	if (!si) { return; }
	pinTreeView.reveal(si, { expand: true, select: false });
	const parentIds = new Set(pins.filter(p => p.parentId).map(p => p.parentId!));
	for (const p of pins) { if (parentIds.has(p.id)) { pinTreeView.reveal(p, { expand: true, select: false }); } }
}

function switchToSession(session: SessionData) {
	const r = sessions.find(s => s.id === session.id);
	if (!r || r.id === activeSessionId) { return; }
	saveSession();
	loadSession(r);
	persist();
}

async function switchSession() {
	saveSession();
	const items = sessions.map(s => ({ label: s.id === activeSessionId ? `$(circle-filled) ${s.name}` : s.name, description: `${Object.keys(s.markedData).length} files`, session: s }));
	const p = await vscode.window.showQuickPick(items, { placeHolder: 'Select session' });
	if (p) { loadSession(p.session); persist(); }
}

async function newSession() {
	const name = await vscode.window.showInputBox({ prompt: 'Session name', placeHolder: 'e.g. Auth Module' });
	if (!name) { return; }
	saveSession();
	sessions.push({ id: `s-${Date.now()}`, name, createdAt: Date.now(), markedData: {}, pinsData: [] });
	loadSession(sessions[sessions.length - 1]);
	persist();
	vscode.window.showInformationMessage(`Created: ${name}`);
}

async function renameSession(sd?: SessionData) {
	const s = sd ? sessions.find(s => s.id === sd.id) : sessions.find(s => s.id === activeSessionId);
	if (!s) { return; }
	const name = await vscode.window.showInputBox({ prompt: 'Rename', value: s.name });
	if (!name) { return; }
	s.name = name; persist(); refreshTree(); updateCoverage(vscode.window.activeTextEditor);
}

async function deleteSession(sd?: SessionData) {
	if (sessions.length <= 1) { vscode.window.showInformationMessage('Cannot delete last session.'); return; }
	const tid = sd?.id ?? activeSessionId;
	const s = sessions.find(s => s.id === tid);
	if (!s) { return; }
	if (await vscode.window.showWarningMessage(`Delete "${s.name}"?`, { modal: true }, 'Delete') !== 'Delete') { return; }
	sessions.splice(sessions.findIndex(s => s.id === tid), 1);
	if (activeSessionId === tid) { loadSession(sessions[0]); } else { persist(); }
}

// --- Pin drag-drop ---

function movePin(pinId: string, newParentId: string | undefined, insertBeforeId?: string) {
	const p = pins.find(p => p.id === pinId);
	if (!p) { return; }
	const oi = pins.indexOf(p); if (oi !== -1) { pins.splice(oi, 1); }
	p.parentId = newParentId;
	if (insertBeforeId) { pins.splice(pins.findIndex(p => p.id === insertBeforeId), 0, p); }
	else { pins.push(p); }
	refreshTree(); saveSession(); persist();
}

const MIME = 'application/vnd.code.tree.codemarkerPinList';
const dnd: vscode.TreeDragAndDropController<any> = {
	dragMimeTypes: [MIME], dropMimeTypes: [MIME],
	handleDrag(src, dt) { dt.set(MIME, new (vscode as any).DataTransferItem(src.filter((s: any) => !(s instanceof SessionItem)).map((s: any) => (s as Pin).id))); },
	handleDrop(tgt, src) {
		const it = src.get(MIME); if (!it) { return; }
		for (const id of (it.value as string[])) {
			const d = pins.find(p => p.id === id); if (!d) { continue; }
			if (tgt instanceof SessionItem || !tgt) { movePin(id, undefined); }
			else { const tp = tgt as Pin; movePin(id, d.parentId === tp.parentId ? tp.parentId : tp.id, (d.parentId === tp.parentId) ? tp.id : undefined); }
		}
	},
};

function deleteSelectedPin() {
	for (const item of pinTreeView.selection) { if (!(item instanceof SessionItem)) { removePin(item as Pin); } }
	if (pinTreeView.selection.length > 0) { saveSession(); persist(); }
}

// --- Persist ---

let _ctx: vscode.ExtensionContext | null = null;
let _persistChain: Promise<void> = Promise.resolve();
let _debounceTimer: ReturnType<typeof setTimeout> | null = null;

function persist(): Promise<void> {
	if (!_ctx) { return Promise.resolve(); }
	// Deep-clone the sessions snapshot to prevent mutation races during async write
	const snapshot = JSON.parse(JSON.stringify({ sessions, activeSessionId }));
	// Chain onto the previous persist so writes are serialized — the last write always wins
	_persistChain = _persistChain.then(() => _ctx!.workspaceState.update(SESSION_STATE_KEY, snapshot));
	return _persistChain;
}

/** Debounced persist for rapid-fire events like edit tracking. */
function schedulePersist() {
	if (_debounceTimer) { clearTimeout(_debounceTimer); }
	_debounceTimer = setTimeout(() => { _debounceTimer = null; persist(); }, 150);
}

// ========== ACTIVATE ==========

export function activate(context: vscode.ExtensionContext) {
	_ctx = context;

	// Init decorations BEFORE loading session (applyDecorations needs them)
	decoRecent = vscode.window.createTextEditorDecorationType({ borderColor: 'rgba(140,170,210,0.8)', borderStyle: 'none none none solid', borderWidth: '0 0 0 4px', overviewRulerColor: 'rgba(140,170,210,0.8)', overviewRulerLane: vscode.OverviewRulerLane.Right });
	decoMedium = vscode.window.createTextEditorDecorationType({ borderColor: 'rgba(140,170,210,0.4)', borderStyle: 'none none none solid', borderWidth: '0 0 0 4px', overviewRulerColor: 'rgba(140,170,210,0.4)', overviewRulerLane: vscode.OverviewRulerLane.Right });
	decoOld    = vscode.window.createTextEditorDecorationType({ borderColor: 'rgba(140,170,210,0.2)', borderStyle: 'none none none solid', borderWidth: '0 0 0 4px', overviewRulerColor: 'rgba(140,170,210,0.2)', overviewRulerLane: vscode.OverviewRulerLane.Right });
	allDecos = [decoRecent, decoMedium, decoOld];

	pinTreeProvider = new PinTreeProvider();
	pinTreeView = vscode.window.createTreeView('codemarker.pinList', { treeDataProvider: pinTreeProvider, showCollapseAll: true, dragAndDropController: dnd });
	context.subscriptions.push(pinTreeView);

	statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	statusBarItem.command = 'codemarker.switchSession';
	context.subscriptions.push(statusBarItem);

	const stored = context.workspaceState.get<{ sessions: SessionRecord[]; activeSessionId: string }>(SESSION_STATE_KEY);
	if (stored?.sessions.length) {
		sessions = stored.sessions; activeSessionId = stored.activeSessionId;
		const a = sessions.find(s => s.id === activeSessionId);
		if (a) { loadSession(a); } else { loadSession(sessions[0]); }
	} else {
		// Try migrating from old state key (v1/v2)
		const oldStored = context.workspaceState.get<{ sessions: SessionRecord[]; activeSessionId: string }>(OLD_SESSION_STATE_KEY);
		if (oldStored?.sessions.length) {
			sessions = oldStored.sessions; activeSessionId = oldStored.activeSessionId;
			const a = sessions.find(s => s.id === activeSessionId);
			if (a) { loadSession(a); } else { loadSession(sessions[0]); }
			// Write migrated data to new key and clear old key
			persist();
			context.workspaceState.update(OLD_SESSION_STATE_KEY, undefined);
		} else {
			sessions = [{ id: `s-${Date.now()}`, name: 'Default', createdAt: Date.now(), markedData: {}, pinsData: [] }];
			activeSessionId = sessions[0].id;
		}
	}

	refreshTree();
	statusBarItem.text = `$(bookmark) ${sessions.find(s => s.id === activeSessionId)?.name ?? 'Default'}`;
	updateCoverage(vscode.window.activeTextEditor);

	const we = (fn: (e: vscode.TextEditor) => void) => { const e = vscode.window.activeTextEditor; if (e) { fn(e); } };

	context.subscriptions.push(
		vscode.commands.registerCommand('codemarker.markSelection', () => we(e => { markSelection(e); })),
		vscode.commands.registerCommand('codemarker.clearSelection', () => we(e => { clearSelection(e); })),
		vscode.commands.registerCommand('codemarker.clearAll', () => we(e => { clearAllInFile(e); })),
		vscode.commands.registerCommand('codemarker.nextMark', () => we(e => { goToNextMark(e); })),
		vscode.commands.registerCommand('codemarker.prevMark', () => we(e => { goToPrevMark(e); })),
		vscode.commands.registerCommand('codemarker.toggleMarks', () => toggleMarks()),
		vscode.commands.registerCommand('codemarker.addPin', () => we(e => { addPin(e); })),
		vscode.commands.registerCommand('codemarker.addPinAsChild', (pp: Pin) => we(e => { addPinAsChild(pp, e); })),
		vscode.commands.registerCommand('codemarker.removePin', (p: Pin) => { removePin(p); saveSession(); persist(); }),
		vscode.commands.registerCommand('codemarker.goToPin', (p: Pin) => { goToPin(p); }),
		vscode.commands.registerCommand('codemarker.switchToSession', (s: SessionData) => switchToSession(s)),
		vscode.commands.registerCommand('codemarker.switchSession', () => switchSession()),
		vscode.commands.registerCommand('codemarker.newSession', () => newSession()),
		vscode.commands.registerCommand('codemarker.renameSession', (s?: SessionData) => renameSession(s)),
		vscode.commands.registerCommand('codemarker.deleteSession', (s?: SessionData) => deleteSession(s)),
		vscode.commands.registerCommand('codemarker.deleteSelectedPin', () => deleteSelectedPin()),
	);

	context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(e => { if (e) { applyDecorations(e); } }));

	// Edit tracking — adjust line numbers for ALL sessions when text changes
	context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(ev => {
		if (ev.document.uri.scheme !== 'file') { return; }
		const uri = ev.document.uri.toString();
		let anyChanged = false;

		// Adjust a single line-mark map; returns true if changed
		function adjustMap(map: Map<number, LineMark>): boolean {
			let ch = false;
			for (const c of ev.contentChanges) {
				const oldLC = c.range.end.line - c.range.start.line;
				const newLC = c.text.split('\n').length - 1;
				const ld = newLC - oldLC;
				if (oldLC === 0 && newLC === 0) {
					// Single-line non-insert edit: keep the mark (line content change doesn't invalidate it)
					continue;
				} else {
					for (let l = c.range.start.line; l <= c.range.end.line; l++) { if (map.delete(l)) { ch = true; } }
					if (ld !== 0) {
						const ts: { m: LineMark; old: number }[] = [];
						for (const [l, m] of map) { if (l > c.range.start.line) { ts.push({ m, old: l }); } }
						ts.sort((a, b) => ld > 0 ? b.old - a.old : a.old - b.old);
						for (const { m, old } of ts) { map.delete(old); m.line += ld; map.set(m.line, m); }
						ch = true;
					}
				}
			}
			return ch;
		}

		// 1. Adjust current in-memory session
		const curMap = marksByUri.get(uri);
		if (curMap && curMap.size > 0) {
			if (adjustMap(curMap)) {
				anyChanged = true;
				if (curMap.size === 0) { marksByUri.delete(uri); }
				for (const e of vscode.window.visibleTextEditors) {
					if (e.document.uri.toString() === uri) { try { applyDecorations(e); } catch (_) { /* ignore render errors */ } }
				}
			}
		}

		// 2. Adjust ALL other sessions' stored marks (so switching sessions doesn't resurrect stale line numbers)
		for (const s of sessions) {
			if (s.id === activeSessionId) { continue; }
			const arr = s.markedData[uri];
			if (!arr || arr.length === 0) { continue; }
			// Convert to Map for adjustment
			const sm = new Map<number, LineMark>();
			for (const m of arr) { sm.set(m.l, { line: m.l, createdAt: m.t }); }
			if (adjustMap(sm)) {
				anyChanged = true;
				if (sm.size === 0) {
					delete s.markedData[uri];
				} else {
					s.markedData[uri] = [...sm.values()].map(m => ({ l: m.line, t: m.createdAt }));
				}
			}
		}

		if (anyChanged) {
			saveSession();
			schedulePersist();
		}
	}));
}

export function deactivate() {
	// Flush any debounced persist and await the final write
	if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
	saveSession();
	return persist();
}
