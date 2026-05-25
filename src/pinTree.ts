import * as vscode from 'vscode';

export interface Pin {
	id: string;
	uri: string;
	line: number;
	character: number;
	label: string;
	parentId?: string;
	createdAt: number;
}

export interface SessionData {
	id: string;
	name: string;
	createdAt: number;
}

export class SessionItem {
	readonly type = 'session';
	constructor(
		public readonly session: SessionData,
		public readonly isActive: boolean,
	) {}
}

type TreeItem = SessionItem | Pin;

export class PinTreeProvider implements vscode.TreeDataProvider<TreeItem> {
	private _onDidChangeTreeData = new vscode.EventEmitter<TreeItem | undefined>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

	private sessions: SessionData[] = [];
	private pins: Pin[] = [];
	private activeSessionId = '';

	refresh(): void {
		this._onDidChangeTreeData.fire(undefined);
	}

	setData(sessions: SessionData[], pins: Pin[], activeSessionId: string): void {
		this.sessions = sessions;
		this.pins = pins;
		this.activeSessionId = activeSessionId;
		this.refresh();
	}

	sessionItems(): SessionItem[] {
		return this.sessions.map(s => new SessionItem(s, s.id === this.activeSessionId));
	}

	rootPins(): Pin[] {
		return this.pins.filter(p => !p.parentId);
	}

	private childrenOfPin(parentId?: string): Pin[] {
		return this.pins.filter(p => p.parentId === parentId);
	}

	private hasPinChildren(pin: Pin): boolean {
		return this.pins.some(p => p.parentId === pin.id);
	}

	getTreeItem(item: TreeItem): vscode.TreeItem {
		if (item instanceof SessionItem) {
			const label = item.isActive ? `$(circle-filled) ${item.session.name}` : item.session.name;
			const treeItem = new vscode.TreeItem(
				label,
				vscode.TreeItemCollapsibleState.Expanded,
			);
			treeItem.contextValue = 'session';
			if (!item.isActive) {
				treeItem.command = {
					command: 'codemarker.switchToSession',
					title: 'Switch Session',
					arguments: [item.session],
				};
			}
			return treeItem;
		}

		// Pin item
		const pin = item as Pin;
		const fileName = pin.uri.split('/').pop() ?? pin.uri;
		const collapsible = this.hasPinChildren(pin)
			? vscode.TreeItemCollapsibleState.Collapsed
			: vscode.TreeItemCollapsibleState.None;
		const treeItem = new vscode.TreeItem(pin.label, collapsible);
		treeItem.description = `${fileName}:${pin.line + 1}:${pin.character + 1}`;
		treeItem.tooltip = `${pin.uri}\nPinned: ${new Date(pin.createdAt).toLocaleString()}`;
		treeItem.contextValue = 'pin';
		treeItem.command = {
			command: 'codemarker.goToPin',
			title: 'Go to Pin',
			arguments: [pin],
		};
		return treeItem;
	}

	getChildren(element?: TreeItem): vscode.ProviderResult<TreeItem[]> {
		if (!element) {
			// Root: show all sessions
			return this.sessions.map(s => new SessionItem(s, s.id === this.activeSessionId));
		}
		if (element instanceof SessionItem) {
			// Only show pins for the active session
			if (element.session.id === this.activeSessionId) {
				return this.childrenOfPin(undefined);
			}
			return [];
		}
		// Pin children (call chain)
		return this.childrenOfPin((element as Pin).id);
	}

	getParent(element: TreeItem): vscode.ProviderResult<TreeItem> {
		if (element instanceof SessionItem) {
			return null;
		}
		const pin = element as Pin;
		if (pin.parentId) {
			return this.pins.find(p => p.id === pin.parentId) ?? null;
		}
		// Root pin → parent is the active session
		return this.sessions.find(s => s.id === this.activeSessionId)
			? new SessionItem(this.sessions.find(s => s.id === this.activeSessionId)!, true)
			: null;
	}
}
