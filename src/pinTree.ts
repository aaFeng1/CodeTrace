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

export class PinTreeProvider implements vscode.TreeDataProvider<Pin> {
	private _onDidChangeTreeData = new vscode.EventEmitter<Pin | undefined>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

	private pins: Pin[] = [];

	refresh(): void {
		this._onDidChangeTreeData.fire(undefined);
	}

	setPins(pins: Pin[]): void {
		this.pins = pins;
		this.refresh();
	}

	getAllPins(): Pin[] {
		return this.pins;
	}

	private childrenOf(parentId?: string): Pin[] {
		return this.pins.filter(p => p.parentId === parentId);
	}

	private hasChildren(pin: Pin): boolean {
		return this.pins.some(p => p.parentId === pin.id);
	}

	getTreeItem(pin: Pin): vscode.TreeItem {
		const fileName = pin.uri.split('/').pop() ?? pin.uri;
		const collapsible = this.hasChildren(pin)
			? vscode.TreeItemCollapsibleState.Collapsed
			: vscode.TreeItemCollapsibleState.None;
		const treeItem = new vscode.TreeItem(pin.label, collapsible);
		treeItem.description = `${fileName}:${pin.line + 1}:${pin.character + 1}`;
		treeItem.tooltip = `${pin.uri}\nPinned: ${new Date(pin.createdAt).toLocaleString()}`;
		treeItem.iconPath = new vscode.ThemeIcon('pin');
		treeItem.command = {
			command: 'codemarker.goToPin',
			title: 'Go to Pin',
			arguments: [pin],
		};
		return treeItem;
	}

	getChildren(element?: Pin): vscode.ProviderResult<Pin[]> {
		if (element) {
			return this.childrenOf(element.id);
		}
		return this.childrenOf(undefined);
	}

	getParent(pin: Pin): vscode.ProviderResult<Pin> {
		if (!pin.parentId) { return null; }
		return this.pins.find(p => p.id === pin.parentId);
	}
}
