import * as vscode from 'vscode';
import { Pin, PinTreeProvider, SessionData, SessionItem } from './pinTree';
import { Note, NoteTreeProvider } from './noteTree';

const STATE_KEY = 'markedIntervals';
const PIN_STATE_KEY = 'pinnedItems';
const SESSION_STATE_KEY = 'codeMarkerSessions';
const DAY = 24 * 60 * 60 * 1000;

interface SerializedPin {
	id: string;
	uri: string;
	line: number;
	character: number;
	label: string;
	parentId?: string;
	createdAt: number;
}

interface SerializedNote {
	id: string;
	uri: string;
	line: number;
	text: string;
	createdAt: number;
}

interface MarkedInterval {
	range: vscode.Range;
	createdAt: number;
}

interface SerializedInterval {
	sl: number; sc: number;
	el: number; ec: number;
	t: number;
}

// --- Session record (full data including marks & pins) ---

interface SessionRecord {
	id: string;
	name: string;
	createdAt: number;
	markedData: Record<string, SerializedInterval[]>;
	pinsData: SerializedPin[];
	notesData: SerializedNote[];
}

let sessions: SessionRecord[] = [];
let activeSessionId: string;

function saveCurrentSession() {
	const s = sessions.find(s => s.id === activeSessionId);
	if (s) {
		s.markedData = serialize();
		s.pinsData = serializePins();
		s.notesData = serializeNotes();
		linesCacheDirty = true;
	}
}

function refreshTree() {
	pinTreeProvider.setData(
		sessions.map(s => ({ id: s.id, name: s.name, createdAt: s.createdAt })),
		pins,
		activeSessionId,
	);
}

function loadSession(session: SessionRecord) {
	markedIntervals.clear();
	pins.length = 0;
	deserialize(session.markedData);
	deserializePins(session.pinsData);
	deserializeNotes(session.notesData ?? []);
	activeSessionId = session.id;
	refreshTree();
	statusBarItem.text = `$(bookmark) ${session.name}`;
	noteTreeProvider.setNotes(notes);
	if (vscode.window.activeTextEditor) { applyNoteDecorations(vscode.window.activeTextEditor); }
	for (const editor of vscode.window.visibleTextEditors) {
		applyDecorations(editor);
	}
	// Auto-expand recursively
	setTimeout(() => expandActiveSession(), 50);
}

async function expandActiveSession() {
	const sessionItem = pinTreeProvider.sessionItems().find(s => s.session.id === activeSessionId);
	if (!sessionItem) { return; }
	pinTreeView.reveal(sessionItem, { expand: true, select: false });
	// Pre-compute parent set
	const parentIds = new Set(pins.filter(p => p.parentId).map(p => p.parentId!));
	// Only reveal pins that have children
	for (const pin of pins) {
		if (parentIds.has(pin.id)) {
			pinTreeView.reveal(pin, { expand: true, select: false });
		}
	}
}

// --- Decoration ---

function makeDecoration(opacity: number, borderAlpha: number): vscode.TextEditorDecorationType {
	return vscode.window.createTextEditorDecorationType({
		backgroundColor: `rgba(140, 170, 210, ${opacity})`,
		overviewRulerColor: `rgba(140, 170, 210, ${borderAlpha})`,
		overviewRulerLane: vscode.OverviewRulerLane.Right,
	});
}

const decoRecent = makeDecoration(0.15, 0.8);
const decoMedium = makeDecoration(0.15, 0.4);
const decoOld    = makeDecoration(0.04, 0.2);
const allDecos = [decoRecent, decoMedium, decoOld];

// --- Note decoration ---
const noteDecoType = vscode.window.createTextEditorDecorationType({
	backgroundColor: 'rgba(200, 140, 80, 0.12)',
	overviewRulerColor: 'rgba(200, 140, 80, 0.5)',
	overviewRulerLane: vscode.OverviewRulerLane.Left,
	isWholeLine: true,
});

const markedIntervals = new Map<string, MarkedInterval[]>();
let showMarks = true;

// --- Pin state ---

const pins: Pin[] = [];
const notes: Note[] = [];
let pinTreeProvider: PinTreeProvider;
let pinTreeView: vscode.TreeView<Pin | import('./pinTree').SessionItem>;
let noteTreeProvider: NoteTreeProvider;
let noteTreeView: vscode.TreeView<Note>;

function posMin(a: vscode.Position, b: vscode.Position): vscode.Position {
	return a.compareTo(b) <= 0 ? a : b;
}

function posMax(a: vscode.Position, b: vscode.Position): vscode.Position {
	return a.compareTo(b) >= 0 ? a : b;
}

function touchesOrOverlaps(a: vscode.Range, b: vscode.Range): boolean {
	return !a.end.isBefore(b.start) && !b.end.isBefore(a.start);
}

function serialize(): Record<string, SerializedInterval[]> {
	const data: Record<string, SerializedInterval[]> = {};
	for (const [uri, intervals] of markedIntervals) {
		data[uri] = intervals.map(mi => ({
			sl: mi.range.start.line, sc: mi.range.start.character,
			el: mi.range.end.line, ec: mi.range.end.character,
			t: mi.createdAt,
		}));
	}
	return data;
}

function deserialize(data: Record<string, SerializedInterval[]>): void {
	for (const [uri, intervals] of Object.entries(data)) {
		markedIntervals.set(uri, intervals.map(
			r => ({ range: new vscode.Range(r.sl, r.sc, r.el, r.ec), createdAt: r.t })
		));
	}
}

function serializePins(): SerializedPin[] {
	return pins.map(p => ({
		id: p.id,
		uri: p.uri,
		line: p.line,
		character: p.character,
		label: p.label,
		parentId: p.parentId,
		createdAt: p.createdAt,
	}));
}

function deserializePins(data: SerializedPin[]): void {
	pins.length = 0;
	pins.push(...data as Pin[]);
}

function serializeNotes(): SerializedNote[] {
	return notes.map(n => ({ id: n.id, uri: n.uri, line: n.line, text: n.text, createdAt: n.createdAt }));
}

function deserializeNotes(data: SerializedNote[]): void {
	notes.length = 0;
	notes.push(...data as Note[]);
}

// --- Time-based coloring ---

function ageBucket(createdAt: number): number {
	const age = Date.now() - createdAt;
	if (age < 1 * DAY) { return 0; }
	if (age < 7 * DAY) { return 1; }
	return 2;
}

function applyDecorations(editor: vscode.TextEditor) {
	for (const deco of allDecos) {
		editor.setDecorations(deco, []);
	}
	if (!showMarks) { return; }

	const intervals = markedIntervals.get(editor.document.uri.toString()) ?? [];
	const buckets: vscode.Range[][] = [[], [], []];
	for (const mi of intervals) {
		buckets[ageBucket(mi.createdAt)].push(mi.range);
	}
	for (let i = 0; i < 3; i++) {
		editor.setDecorations(allDecos[i], buckets[i]);
	}
	updateCoverage(editor);
	applyNoteDecorations(editor);
}

function applyNoteDecorations(editor: vscode.TextEditor) {
	if (!showMarks) { editor.setDecorations(noteDecoType, []); return; }
	const uri = editor.document.uri.toString();
	const fileNotes = notes.filter(n => n.uri === uri);
	const ranges = fileNotes.map(n => new vscode.Range(n.line, 0, n.line, 0));
	editor.setDecorations(noteDecoType, ranges);
}


// --- Edit tracking ---

function adjustRanges(range: vscode.Range, change: vscode.TextDocumentContentChangeEvent): vscode.Range[] {
	const oldStart = change.range.start;
	const oldEnd = change.range.end;

	// Pure insert — split the range so new characters are not marked
	if (oldStart.isEqual(oldEnd) && change.text.length > 0) {
		if (oldStart.isAfterOrEqual(range.end) || oldStart.isBeforeOrEqual(range.start)) {
			// Insert outside the range → shift range if after
			if (oldStart.isBeforeOrEqual(range.start)) {
				const insertedLines = change.text.split('\n');
				const newEndLine = oldStart.line + insertedLines.length - 1;
				const lastLineLen = insertedLines[insertedLines.length - 1].length;
				const newEnd = new vscode.Position(newEndLine, insertedLines.length === 1 ? oldStart.character + lastLineLen : lastLineLen);
				const lineDelta = newEndLine - oldEnd.line;
				const charDelta = range.start.line === oldEnd.line ? newEnd.character - oldEnd.character : 0;
				const shiftedStart = new vscode.Position(range.start.line + lineDelta, range.start.character + (range.start.line === oldEnd.line ? charDelta : 0));
				const shiftedEnd = new vscode.Position(range.end.line + lineDelta, range.end.character + (range.end.line === oldEnd.line ? charDelta : 0));
				return [new vscode.Range(shiftedStart, shiftedEnd)];
			}
			return [range];
		}
		// Insert inside the range → split
		const before = new vscode.Range(range.start, oldStart);
		const insertedLines = change.text.split('\n');
		const newEndLine = oldStart.line + insertedLines.length - 1;
		const lastLineLen = insertedLines[insertedLines.length - 1].length;
		const afterStart = new vscode.Position(newEndLine, insertedLines.length === 1 ? oldStart.character + lastLineLen : lastLineLen);
		const lineDelta = newEndLine - oldEnd.line;
		const charDelta = range.end.line === oldEnd.line ? afterStart.character - oldEnd.character : 0;
		const shiftedEnd = new vscode.Position(range.end.line + lineDelta, range.end.character + (range.end.line === oldEnd.line ? charDelta : 0));
		const after = new vscode.Range(afterStart, shiftedEnd);
		const result: vscode.Range[] = [];
		if (before.start.isBefore(before.end)) { result.push(before); }
		if (after.start.isBefore(after.end)) { result.push(after); }
		return result;
	}

	// Delete or replace — adjust range
	const insertedLines = change.text.split('\n');
	const newEndLine = oldStart.line + insertedLines.length - 1;
	const lastLineLen = insertedLines[insertedLines.length - 1].length;
	const newEnd = new vscode.Position(
		newEndLine,
		insertedLines.length === 1 ? oldStart.character + lastLineLen : lastLineLen,
	);
	const lineDelta = newEndLine - oldEnd.line;

	function shift(pos: vscode.Position): vscode.Position {
		if (pos.isBeforeOrEqual(oldStart)) { return pos; }
		if (pos.isAfter(oldEnd)) {
			if (pos.line === oldEnd.line) {
				const charDelta = newEnd.character - oldEnd.character;
				return new vscode.Position(pos.line + lineDelta, pos.character + charDelta);
			}
			return new vscode.Position(pos.line + lineDelta, pos.character);
		}
		return oldStart;
	}

	const adjustedStart = shift(range.start);
	const adjustedEnd = shift(range.end);
	if (adjustedStart.line > adjustedEnd.line || (adjustedStart.line === adjustedEnd.line && adjustedStart.character >= adjustedEnd.character)) {
		return [];
	}
	return [new vscode.Range(adjustedStart, adjustedEnd)];
}

// --- Mark / Clear operations ---

function markSelection(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	let intervals = markedIntervals.get(uri) ?? [];

	for (const sel of editor.selections) {
		if (sel.isEmpty) { continue; }

		let mergedStart = sel.start;
		let mergedEnd = sel.end;
		let mergedCreatedAt = Date.now();
		const remaining: MarkedInterval[] = [];

		for (const mi of intervals) {
			if (touchesOrOverlaps(mi.range, sel)) {
				mergedStart = posMin(mergedStart, mi.range.start);
				mergedEnd = posMax(mergedEnd, mi.range.end);
				mergedCreatedAt = Math.min(mergedCreatedAt, mi.createdAt);
			} else {
				remaining.push(mi);
			}
		}

		remaining.push({
			range: new vscode.Range(mergedStart, mergedEnd),
			createdAt: mergedCreatedAt,
		});
		remaining.sort((a, b) => a.range.start.compareTo(b.range.start));
		intervals = remaining;
	}

	markedIntervals.set(uri, intervals);
saveCurrentSession();
	saveCurrentSession();
	applyDecorations(editor);
}

function clearSelection(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	const intervals = markedIntervals.get(uri);
	if (!intervals || intervals.length === 0) {
		vscode.window.showInformationMessage('No marked ranges in this file.');
		return;
	}

	const sels = editor.selections.filter(s => !s.isEmpty);
	if (sels.length === 0) { return; }

	let changed = false;
	const result: MarkedInterval[] = [];

	for (const mi of intervals) {
		let parts: MarkedInterval[] = [mi];

		for (const sel of sels) {
			const nextParts: MarkedInterval[] = [];
			for (const part of parts) {
				if (sel.end.compareTo(part.range.start) <= 0 || sel.start.compareTo(part.range.end) >= 0) {
					nextParts.push(part);
				} else {
					changed = true;
					if (part.range.start.isBefore(sel.start)) {
						nextParts.push({
							range: new vscode.Range(part.range.start, sel.start),
							createdAt: part.createdAt,
						});
					}
					if (sel.end.isBefore(part.range.end)) {
						nextParts.push({
							range: new vscode.Range(sel.end, part.range.end),
							createdAt: part.createdAt,
						});
					}
				}
			}
			parts = nextParts;
		}

		result.push(...parts);
	}

	if (!changed) {
		vscode.window.showInformationMessage('No marked range overlaps with the current selection.');
		return;
	}

	markedIntervals.set(uri, result);
	saveCurrentSession();
	applyDecorations(editor);
}

function clearAllInFile(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	if (!markedIntervals.has(uri)) {
		vscode.window.showInformationMessage('No marked ranges in this file.');
		return;
	}
	markedIntervals.delete(uri);
	saveCurrentSession();
	applyDecorations(editor);
	vscode.window.showInformationMessage('All marks cleared in this file.');
}

function goToNextMark(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	const intervals = markedIntervals.get(uri);
	if (!intervals || intervals.length === 0) { return; }

	const cursor = editor.selection.active;
	for (const mi of intervals) {
		if (mi.range.start.isAfter(cursor)) {
			editor.selection = new vscode.Selection(mi.range.start, mi.range.start);
			editor.revealRange(mi.range);
			return;
		}
	}
	const first = intervals[0];
	editor.selection = new vscode.Selection(first.range.start, first.range.start);
	editor.revealRange(first.range);
}

function goToPrevMark(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	const intervals = markedIntervals.get(uri);
	if (!intervals || intervals.length === 0) { return; }

	const cursor = editor.selection.active;
	for (let i = intervals.length - 1; i >= 0; i--) {
		if (intervals[i].range.start.isBefore(cursor)) {
			editor.selection = new vscode.Selection(intervals[i].range.start, intervals[i].range.start);
			editor.revealRange(intervals[i].range);
			return;
		}
	}
	const last = intervals[intervals.length - 1];
	editor.selection = new vscode.Selection(last.range.start, last.range.start);
	editor.revealRange(last.range);
}

function toggleMarks() {
	showMarks = !showMarks;
	for (const editor of vscode.window.visibleTextEditors) {
		applyDecorations(editor);
	}
	vscode.window.showInformationMessage(showMarks ? 'Marks shown' : 'Marks hidden');
}

// --- Pin operations ---

function pinLabel(editor: vscode.TextEditor): string {
	if (!editor.selection.isEmpty) {
		return editor.document.getText(editor.selection).trim().slice(0, 80);
	}
	const wordRange = editor.document.getWordRangeAtPosition(editor.selection.active);
	if (wordRange) {
		return editor.document.getText(wordRange).slice(0, 80);
	}
	const lineText = editor.document.lineAt(editor.selection.active.line).text.trim();
	return lineText.slice(0, 80) || `Line ${editor.selection.active.line + 1}`;
}

function addPin(editor: vscode.TextEditor) {
	const pin: Pin = {
		id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
		uri: editor.document.uri.toString(),
		line: editor.selection.active.line,
		character: editor.selection.active.character,
		label: pinLabel(editor),
		createdAt: Date.now(),
	};

	pins.push(pin);
	refreshTree();
	vscode.window.showInformationMessage(`Pinned: ${pin.label}`);
}

function addPinAsChild(parentPin: Pin, editor: vscode.TextEditor) {
	const pin: Pin = {
		id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
		uri: editor.document.uri.toString(),
		line: editor.selection.active.line,
		character: editor.selection.active.character,
		label: pinLabel(editor),
		parentId: parentPin.id,
		createdAt: Date.now(),
	};

	pins.push(pin);
	refreshTree();
	// Expand parent to show the new child
	setTimeout(() => pinTreeView.reveal(pin, { expand: true, select: false }), 50);
	vscode.window.showInformationMessage(`Pinned (called by ${parentPin.label}): ${pin.label}`);
}

function removePin(pin: Pin) {
	// Cascade delete children first
	const children = pins.filter(p => p.parentId === pin.id);
	for (const child of children) {
		removePin(child);
	}
	const idx = pins.findIndex(p => p.id === pin.id);
	if (idx !== -1) {
		pins.splice(idx, 1);
	}
	refreshTree();
}

async function goToPin(pin: Pin) {
	const uri = vscode.Uri.parse(pin.uri);
	const doc = await vscode.workspace.openTextDocument(uri);
	const editor = await vscode.window.showTextDocument(doc);
	editor.selection = new vscode.Selection(pin.line, pin.character, pin.line, pin.character);
	editor.revealRange(new vscode.Range(pin.line, pin.character, pin.line, pin.character), vscode.TextEditorRevealType.InCenter);
}


// --- Note operations ---

async function addNote(editor: vscode.TextEditor) {
	const text = await vscode.window.showInputBox({ prompt: 'Note text', placeHolder: 'e.g. This has a bug when x is null' });
	if (!text) { return; }
	const note: Note = {
		id: `note-${Date.now()}`,
		uri: editor.document.uri.toString(),
		line: editor.selection.active.line,
		text,
		createdAt: Date.now(),
	};
	notes.push(note);
	noteTreeProvider.refresh();
	applyNoteDecorations(editor);
	vscode.window.showInformationMessage(`Note added: ${note.text.slice(0, 40)}`);
}

async function editNote(note: Note) {
	const text = await vscode.window.showInputBox({ prompt: 'Edit note', value: note.text });
	if (!text) { return; }
	note.text = text;
	noteTreeProvider.refresh();
	for (const editor of vscode.window.visibleTextEditors) {
		if (editor.document.uri.toString() === note.uri) {
			applyNoteDecorations(editor);
		}
	}
}

function removeNote(note: Note) {
	const idx = notes.findIndex(n => n.id === note.id);
	if (idx !== -1) { notes.splice(idx, 1); }
	noteTreeProvider.refresh();
	for (const editor of vscode.window.visibleTextEditors) {
		if (editor.document.uri.toString() === note.uri) {
			applyNoteDecorations(editor);
		}
	}
}

async function goToNote(note: Note) {
	const uri = vscode.Uri.parse(note.uri);
	const doc = await vscode.workspace.openTextDocument(uri);
	const editor = await vscode.window.showTextDocument(doc);
	editor.selection = new vscode.Selection(note.line, 0, note.line, 0);
	editor.revealRange(new vscode.Range(note.line, 0, note.line, 0), vscode.TextEditorRevealType.InCenter);
}

function deleteSelectedNote() {
	const selection = noteTreeView.selection;
	for (const item of selection) { removeNote(item); }
	persistSessions();
}
// --- Status bar ---

let statusBarItem: vscode.StatusBarItem;
let markedLinesCache = 0;
let linesCacheDirty = true;

function sessionMarkedLines(): number {
	if (!linesCacheDirty) { return markedLinesCache; }
	const s = sessions.find(s => s.id === activeSessionId);
	if (!s) { return 0; }
	let lines = 0;
	for (const [, intervals] of Object.entries(s.markedData)) {
		for (const r of intervals) {
			lines += (r.el - r.sl) + 1;
		}
	}
	markedLinesCache = lines;
	linesCacheDirty = false;
	return lines;
}

function invalidateLinesCache() {
	linesCacheDirty = true;
}

function updateCoverage(editor: vscode.TextEditor | undefined) {
	if (!editor || editor.document.uri.scheme !== 'file' || !showMarks) {
		return;
	}
	const intervals = markedIntervals.get(editor.document.uri.toString());
	const name = sessions.find(s => s.id === activeSessionId)?.name ?? 'Default';
	const lines = sessionMarkedLines();
	if (!intervals || intervals.length === 0) {
		statusBarItem.text = `$(bookmark) ${name} | ${lines}L | 0%`;
		statusBarItem.show();
		return;
	}
	const total = editor.document.getText().length;
	if (total === 0) { return; }
	let marked = 0;
	for (const mi of intervals) {
		marked += editor.document.offsetAt(mi.range.end) - editor.document.offsetAt(mi.range.start);
	}
	const pct = Math.min(100, Math.round((marked / total) * 100));
	statusBarItem.text = `$(bookmark) ${name} | ${lines}L | ${pct}%`;
	statusBarItem.tooltip = `${marked} / ${total} characters marked`;
	statusBarItem.show();
}

// --- Session operations ---

function switchToSession(session: SessionData) {
	const record = sessions.find(s => s.id === session.id);
	if (!record || record.id === activeSessionId) { return; }
	saveCurrentSession();
	loadSession(record);
	persistSessions();
}

async function switchSession() {
	saveCurrentSession();
	const items = sessions.map(s => ({
		label: s.id === activeSessionId ? `$(circle-filled) ${s.name}` : s.name,
		description: `${Object.keys(s.markedData).length} files, ${s.pinsData.length} pins`,
		session: s,
	}));
	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: 'Select session',
	});
	if (picked) {
		loadSession(picked.session);
		persistSessions();
	}
}

async function newSession() {
	const name = await vscode.window.showInputBox({
		prompt: 'Session name',
		placeHolder: 'e.g. Auth Module',
	});
	if (!name) { return; }
	saveCurrentSession();
	const session: SessionRecord = {
		id: `session-${Date.now()}`,
		name,
		createdAt: Date.now(),
		markedData: {},
		pinsData: [],
		notesData: [],
	};
	sessions.push(session);
	loadSession(session);
	persistSessions();
	vscode.window.showInformationMessage(`Session created: ${name}`);
}

async function renameSession(sessionData?: SessionData) {
	const session = sessionData
		? sessions.find(s => s.id === sessionData.id)
		: sessions.find(s => s.id === activeSessionId);
	if (!session) { return; }
	const name = await vscode.window.showInputBox({
		prompt: 'Rename session',
		value: session.name,
	});
	if (!name) { return; }
	session.name = name;
	persistSessions();
	refreshTree();
	statusBarItem.text = `$(bookmark) ${name}`;
	updateCoverage(vscode.window.activeTextEditor);
	vscode.window.showInformationMessage(`Session renamed: ${name}`);
}

async function deleteSession(sessionData?: SessionData) {
	if (sessions.length <= 1) {
		vscode.window.showInformationMessage('Cannot delete the last session.');
		return;
	}
	const targetId = sessionData?.id ?? activeSessionId;
	const session = sessions.find(s => s.id === targetId);
	if (!session) { return; }
	const confirm = await vscode.window.showWarningMessage(
		`Delete session "${session.name}" and all its marks and pins?`,
		{ modal: true },
		'Delete',
	);
	if (confirm !== 'Delete') { return; }

	const idx = sessions.findIndex(s => s.id === targetId);
	sessions.splice(idx, 1);

	if (activeSessionId === targetId) {
		const next = sessions[0];
		loadSession(next);
	} else {
		persistSessions();
	}
	vscode.window.showInformationMessage(`Session "${session.name}" deleted.`);
}

// --- Persistence ---

function persistSessions() {
	saveCurrentSession();
	contextForPersist?.workspaceState.update(SESSION_STATE_KEY, { sessions, activeSessionId });
}

let contextForPersist: vscode.ExtensionContext | null = null;

function deleteSelectedPin() {
	const selection = pinTreeView.selection;
	for (const item of selection) {
		if (!(item instanceof SessionItem)) {
			removePin(item as Pin);
		}
	}
	if (selection.length > 0) {
		persistSessions();
	}
}

function movePin(pinId: string, newParentId: string | undefined, insertBeforeId?: string) {
	const pin = pins.find(p => p.id === pinId);
	if (!pin) { return; }
	const oldIdx = pins.indexOf(pin);
	if (oldIdx !== -1) { pins.splice(oldIdx, 1); }
	pin.parentId = newParentId;
	if (insertBeforeId) {
		const beforeIdx = pins.findIndex(p => p.id === insertBeforeId);
		pins.splice(beforeIdx, 0, pin);
	} else {
		pins.push(pin);
	}
	refreshTree();
	persistSessions();
}

const MIME_PIN = 'application/vnd.code.tree.codemarkerPinList';

const pinDragDropController: vscode.TreeDragAndDropController<any> = {
	dragMimeTypes: [MIME_PIN],
	dropMimeTypes: [MIME_PIN],
	handleDrag(source, dataTransfer) {
		const ids = source.filter(s => !(s instanceof SessionItem)).map(s => (s as Pin).id);
		dataTransfer.set(MIME_PIN, new (vscode as any).DataTransferItem(ids));
	},
		handleDrop(target, sources) {
			const item = sources.get(MIME_PIN);
			if (!item) { return; }
			const ids: string[] = item.value as string[];
			for (const id of ids) {
				const dragged = pins.find(p => p.id === id);
				if (!dragged) { continue; }
				if (target instanceof SessionItem || !target) {
					// Drop on session/empty → move to root
					movePin(id, undefined);
				} else {
					const targetPin = target as Pin;
					if (dragged.parentId === targetPin.parentId) {
						// Same parent → reorder before target
						movePin(id, targetPin.parentId, targetPin.id);
					} else {
						// Different parent → make child of target
						movePin(id, targetPin.id);
					}
				}
			}
		},
};

export function activate(context: vscode.ExtensionContext) {
	contextForPersist = context;

	// Load sessions or migrate old data
	const stored = context.workspaceState.get<{ sessions: SessionRecord[]; activeSessionId: string }>(SESSION_STATE_KEY);
	if (stored && stored.sessions.length > 0) {
		sessions = stored.sessions;
		activeSessionId = stored.activeSessionId;
		const active = sessions.find(s => s.id === activeSessionId);
		if (active) {
			deserialize(active.markedData);
			deserializePins(active.pinsData);
		}
	} else {
		// Migrate from old format
		const oldMarked = context.workspaceState.get<Record<string, SerializedInterval[]>>(STATE_KEY);
		const oldPins = context.workspaceState.get<SerializedPin[]>(PIN_STATE_KEY);
		const migrated: SessionRecord = {
			id: `session-${Date.now()}`,
			name: 'Default',
			createdAt: Date.now(),
			markedData: oldMarked ?? {},
				notesData: [],
			pinsData: oldPins ?? [],
		};
		if (oldMarked) { deserialize(oldMarked); }
		if (oldPins) { deserializePins(oldPins); }
		sessions = [migrated];
		activeSessionId = migrated.id;
		context.workspaceState.update(STATE_KEY, undefined);
		context.workspaceState.update(PIN_STATE_KEY, undefined);
	}

	pinTreeProvider = new PinTreeProvider();
	pinTreeView = vscode.window.createTreeView('codemarker.pinList', {
		treeDataProvider: pinTreeProvider,
		showCollapseAll: true,
		dragAndDropController: pinDragDropController,
	});
	context.subscriptions.push(pinTreeView);

	// Hover provider for notes
	context.subscriptions.push(
		vscode.languages.registerHoverProvider({ scheme: 'file' }, {
			provideHover(document, position) {
				const lineNotes = notes.filter(n => n.uri === document.uri.toString() && n.line === position.line);
				if (lineNotes.length === 0) { return; }
				const content = lineNotes.map(n => `📝 ${n.text}`).join('\n---\n');
				return new vscode.Hover(new vscode.MarkdownString(content));
			},
		}),
	);

	noteTreeProvider = new NoteTreeProvider();
	noteTreeProvider.setNotes(notes);
	noteTreeView = vscode.window.createTreeView('codemarker.noteList', {
		treeDataProvider: noteTreeProvider,
	});
	context.subscriptions.push(noteTreeView);

	refreshTree();

	statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	statusBarItem.command = 'codemarker.switchSession';
	statusBarItem.text = `$(bookmark) ${sessions.find(s => s.id === activeSessionId)?.name ?? 'Default'}`;
	statusBarItem.tooltip = 'Click to switch session';
	context.subscriptions.push(statusBarItem);
	updateCoverage(vscode.window.activeTextEditor);

	function persist() { persistSessions(); }
	function persistPins() { persistSessions(); }

	function withEditor(fn: (editor: vscode.TextEditor) => void) {
		const editor = vscode.window.activeTextEditor;
		if (!editor) { return; }
		fn(editor);
	}

	context.subscriptions.push(
		vscode.commands.registerCommand('codemarker.markSelection', () => {
			withEditor(editor => { markSelection(editor); persist(); });
		}),
		vscode.commands.registerCommand('codemarker.clearSelection', () => {
			withEditor(editor => { clearSelection(editor); persist(); });
		}),
		vscode.commands.registerCommand('codemarker.clearAll', () => {
			withEditor(editor => { clearAllInFile(editor); persist(); });
		}),
		vscode.commands.registerCommand('codemarker.nextMark', () => {
			withEditor(editor => { goToNextMark(editor); });
		}),
		vscode.commands.registerCommand('codemarker.prevMark', () => {
			withEditor(editor => { goToPrevMark(editor); });
		}),
		vscode.commands.registerCommand('codemarker.toggleMarks', () => {
			toggleMarks();
		}),
		vscode.commands.registerCommand('codemarker.addPin', () => {
			withEditor(editor => { addPin(editor); persistPins(); });
		}),
		vscode.commands.registerCommand('codemarker.addPinAsChild', (parentPin: Pin) => {
			withEditor(editor => { addPinAsChild(parentPin, editor); persistPins(); });
		}),
		vscode.commands.registerCommand('codemarker.removePin', (pin: Pin) => {
			removePin(pin);
			persistPins();
		}),
			vscode.commands.registerCommand("codemarker.deleteSelectedPin", () => {
				deleteSelectedPin();
			}),
		vscode.commands.registerCommand('codemarker.goToPin', (pin: Pin) => {
			goToPin(pin);
		}),
		vscode.commands.registerCommand('codemarker.switchToSession', (session: SessionData) => {
			switchToSession(session);
		}),
		vscode.commands.registerCommand('codemarker.switchSession', () => {
			switchSession();
		}),
		vscode.commands.registerCommand('codemarker.newSession', () => {
			newSession();
		}),
		vscode.commands.registerCommand('codemarker.renameSession', (session?: SessionData) => {
			renameSession(session);
		}),
		vscode.commands.registerCommand('codemarker.deleteSession', (session?: SessionData) => {
			deleteSession(session);
		}),
		vscode.commands.registerCommand('codemarker.addNote', () => {
			withEditor(editor => { addNote(editor); persistSessions(); });
		}),
		vscode.commands.registerCommand('codemarker.editNote', (note: Note) => {
			editNote(note).then(() => persistSessions());
		}),
		vscode.commands.registerCommand('codemarker.removeNote', (note: Note) => {
			removeNote(note);
			persistSessions();
		}),
		vscode.commands.registerCommand('codemarker.goToNote', (note: Note) => {
			goToNote(note);
		}),
		vscode.commands.registerCommand('codemarker.deleteSelectedNote', () => {
			deleteSelectedNote();
		}),
	);

	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(editor => {
			if (editor) { applyDecorations(editor); }
				if (editor) { applyNoteDecorations(editor); }
		}),
	);

	// Track edits to adjust mark positions across all sessions
	context.subscriptions.push(
		vscode.workspace.onDidChangeTextDocument(event => {
			if (event.document.uri.scheme !== 'file') { return; }
			const uri = event.document.uri.toString();

			// Adjust a single interval list, return true if changed
			function adjustList(intervals: MarkedInterval[]): { list: MarkedInterval[]; changed: boolean } {
				let changed = false;
				let pending = intervals.map(mi => mi.range);
				for (const change of event.contentChanges) {
					const next: vscode.Range[] = [];
					for (const r of pending) {
						next.push(...adjustRanges(r, change));
					}
					pending = next;
				}
				if (pending.length !== intervals.length) { changed = true; } else {
					for (let k = 0; k < intervals.length; k++) {
						if (!pending[k].isEqual(intervals[k].range)) { changed = true; break; }
					}
				}
				const result: MarkedInterval[] = pending.map((r, j) => ({
					range: r,
					createdAt: intervals[Math.min(j, intervals.length - 1)].createdAt,
				}));
				return { list: result, changed };
			}

			let anyChanged = false;

			// Update current in-memory session
			const curIntervals = markedIntervals.get(uri);
			if (curIntervals && curIntervals.length > 0) {
				const { list, changed } = adjustList(curIntervals);
				if (changed) {
					anyChanged = true;
					if (list.length === 0) {
						markedIntervals.delete(uri);
					} else {
						markedIntervals.set(uri, list);
					}
					for (const editor of vscode.window.visibleTextEditors) {
						if (editor.document.uri.toString() === uri) {
							applyDecorations(editor);
						}
					}
				}
			}

			// Update other sessions' stored data
			for (const session of sessions) {
				if (session.id === activeSessionId) { continue; }
				const stored = session.markedData[uri];
				if (!stored || stored.length === 0) { continue; }
				// Convert to MarkedInterval[] for adjustment
				const intervals: MarkedInterval[] = stored.map(r => ({
					range: new vscode.Range(r.sl, r.sc, r.el, r.ec),
					createdAt: r.t,
				}));
				const { list, changed } = adjustList(intervals);
				if (changed) {
					anyChanged = true;
					if (list.length === 0) {
						delete session.markedData[uri];
					} else {
						session.markedData[uri] = list.map(mi => ({
							sl: mi.range.start.line, sc: mi.range.start.character,
							el: mi.range.end.line, ec: mi.range.end.character,
							t: mi.createdAt,
						}));
					}
				}
			}

			if (anyChanged) {
				persistSessions();
			}
		}),
	);
}

export function deactivate() {}
