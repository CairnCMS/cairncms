import { mdFragment } from '@/utils/md';

const mentionPattern = /(^|\s)@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/**
 * Render a comment as markdown with any HTML in it shown as text
 */
function renderMarkdown(comment: string): DocumentFragment {
	return mdFragment(comment, { target: '_blank', html: false });
}

/**
 * The text nodes a mention can appear in: everything a reader sees outside code
 */
function mentionTextNodes(root: Node): Text[] {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) =>
			node.parentElement?.closest('code, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
	});

	const nodes: Text[] = [];

	while (walker.nextNode()) {
		nodes.push(walker.currentNode as Text);
	}

	return nodes;
}

/**
 * The IDs of the users a comment mentions, found the same way `renderComment` finds them
 */
export function mentionIds(comment: string): string[] {
	const ids = new Set<string>();

	for (const node of mentionTextNodes(renderMarkdown(comment))) {
		for (const match of node.data.matchAll(mentionPattern)) {
			ids.add(match[2]!);
		}
	}

	return [...ids];
}

/**
 * Render a comment, replacing each mention of a user in `names` with a mark that shows the name as text
 */
export function renderComment(comment: string, names: Record<string, string>): DocumentFragment {
	const fragment = renderMarkdown(comment);

	for (const node of mentionTextNodes(fragment)) {
		const parts: Node[] = [];
		let consumed = 0;

		for (const match of node.data.matchAll(mentionPattern)) {
			const name = names[match[2]!];

			if (name === undefined) continue;

			const start = match.index! + match[1]!.length;
			parts.push(document.createTextNode(node.data.slice(consumed, start)));

			const mark = document.createElement('mark');
			mark.textContent = name;
			parts.push(mark);

			consumed = match.index! + match[0].length;
		}

		if (parts.length === 0) continue;

		parts.push(document.createTextNode(node.data.slice(consumed)));
		node.replaceWith(...parts);
	}

	return fragment;
}
