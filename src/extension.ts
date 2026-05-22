import * as vscode from 'vscode';
import { Pin, PinTreeProvider } from './pinTree';

const STATE_KEY = 'markedIntervals';
const PIN_STATE_KEY = 'pinnedItems';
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

interface MarkedInterval {
	range: vscode.Range;
	createdAt: number;
}

interface SerializedInterval {
	sl: number; sc: number;
	el: number; ec: number;
	t: number;
}

// Three decoration types for time-based coloring
function makeDecoration(opacity: number, borderAlpha: number): vscode.TextEditorDecorationType {
	return vscode.window.createTextEditorDecorationType({
		backgroundColor: `rgba(100, 140, 200, ${opacity})`,
		border: `1px solid rgba(100, 140, 200, ${borderAlpha})`,
		borderRadius: '2px',
		overviewRulerColor: `rgba(100, 140, 200, ${borderAlpha})`,
		overviewRulerLane: vscode.OverviewRulerLane.Right,
	});
}

const decoRecent = makeDecoration(0.15, 0.8);  // < 1 day
const decoMedium = makeDecoration(0.08, 0.4);  // 1–7 days
const decoOld    = makeDecoration(0.04, 0.2);  // > 7 days
const allDecos = [decoRecent, decoMedium, decoOld];

const markedIntervals = new Map<string, MarkedInterval[]>();
let showMarks = true;

// --- Pin state ---
const pins: Pin[] = [];
let pinTreeProvider: PinTreeProvider;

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

// --- Time-based color bucketing ---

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
}

// --- Edit tracking ---

function adjustRange(range: vscode.Range, change: vscode.TextDocumentContentChangeEvent): vscode.Range | null {
	const oldStart = change.range.start;
	const oldEnd = change.range.end;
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
		// Inside the replaced region
		return oldStart;
	}

	const adjustedStart = shift(range.start);
	const adjustedEnd = shift(range.end);
	if (adjustedStart.line > adjustedEnd.line || (adjustedStart.line === adjustedEnd.line && adjustedStart.character >= adjustedEnd.character)) {
		return null;
	}
	return new vscode.Range(adjustedStart, adjustedEnd);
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
	applyDecorations(editor);
}

function clearAllInFile(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	if (!markedIntervals.has(uri)) {
		vscode.window.showInformationMessage('No marked ranges in this file.');
		return;
	}
	markedIntervals.delete(uri);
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
	const line = editor.selection.active.line;
	const col = editor.selection.active.character;

	const pin: Pin = {
		id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
		uri: editor.document.uri.toString(),
		line,
		character: col,
		label: pinLabel(editor),
		createdAt: Date.now(),
	};

	pins.push(pin);
	pinTreeProvider.refresh();
	vscode.window.showInformationMessage(`Pinned: ${pin.label}`);
}

function addPinAsChild(parentPin: Pin, editor: vscode.TextEditor) {
	const line = editor.selection.active.line;
	const col = editor.selection.active.character;

	const pin: Pin = {
		id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
		uri: editor.document.uri.toString(),
		line,
		character: col,
		label: pinLabel(editor),
		parentId: parentPin.id,
		createdAt: Date.now(),
	};

	pins.push(pin);
	pinTreeProvider.refresh();
	vscode.window.showInformationMessage(`Pinned (called by ${parentPin.label}): ${pin.label}`);
}

function removePin(pin: Pin) {
	// Orphan children
	for (const p of pins) {
		if (p.parentId === pin.id) {
			p.parentId = undefined;
		}
	}
	const idx = pins.findIndex(p => p.id === pin.id);
	if (idx !== -1) {
		pins.splice(idx, 1);
		pinTreeProvider.refresh();
	}
}

async function goToPin(pin: Pin) {
	const uri = vscode.Uri.parse(pin.uri);
	const doc = await vscode.workspace.openTextDocument(uri);
	const editor = await vscode.window.showTextDocument(doc);
	editor.selection = new vscode.Selection(pin.line, pin.character, pin.line, pin.character);
	editor.revealRange(new vscode.Range(pin.line, pin.character, pin.line, pin.character), vscode.TextEditorRevealType.InCenter);
}

export function activate(context: vscode.ExtensionContext) {
	const saved = context.globalState.get<Record<string, SerializedInterval[]>>(STATE_KEY);
	if (saved) {
		deserialize(saved);
	}

	const savedPins = context.globalState.get<SerializedPin[]>(PIN_STATE_KEY);
	if (savedPins) {
		deserializePins(savedPins);
	}

	pinTreeProvider = new PinTreeProvider();
	pinTreeProvider.setPins(pins);

	function persist() {
		context.globalState.update(STATE_KEY, serialize());
	}

	function persistPins() {
		context.globalState.update(PIN_STATE_KEY, serializePins());
	}

	function withEditor(fn: (editor: vscode.TextEditor) => void) {
		const editor = vscode.window.activeTextEditor;
		if (!editor) { return; }
		fn(editor);
	}

	context.subscriptions.push(
		vscode.window.registerTreeDataProvider('codemarker.pinList', pinTreeProvider),
	);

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
		vscode.commands.registerCommand('codemarker.goToPin', (pin: Pin) => {
			goToPin(pin);
		}),
	);

	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(editor => {
			if (editor) { applyDecorations(editor); }
		}),
	);

	// Track edits to adjust mark positions
	context.subscriptions.push(
		vscode.workspace.onDidChangeTextDocument(event => {
			if (event.document.uri.scheme !== 'file') { return; }
			const uri = event.document.uri.toString();
			const intervals = markedIntervals.get(uri);
			if (!intervals || intervals.length === 0) { return; }

			let changed = false;
			const newIntervals: MarkedInterval[] = [];

			for (const mi of intervals) {
				let cur: vscode.Range | null = mi.range;
				for (const change of event.contentChanges) {
					if (!cur) { break; }
					cur = adjustRange(cur, change);
				}
				if (cur) {
					newIntervals.push({ range: cur, createdAt: mi.createdAt });
					if (!cur.isEqual(mi.range)) { changed = true; }
				} else {
					changed = true;
				}
			}

			if (changed) {
				if (newIntervals.length === 0) {
					markedIntervals.delete(uri);
				} else {
					markedIntervals.set(uri, newIntervals);
				}
				for (const editor of vscode.window.visibleTextEditors) {
					if (editor.document.uri.toString() === uri) {
						applyDecorations(editor);
					}
				}
				persist();
			}
		}),
	);
}

export function deactivate() {}
