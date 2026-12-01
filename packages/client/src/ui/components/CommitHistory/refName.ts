// A ref chip truncates its name in the middle: the lead and the tail always show, the middle
// gives up its width and carries the ellipsis. Splitting into three spans (rather than giving a
// head a minimum width) keeps the parts flush - a minimum wider than a short head, such as the
// "1.1.0" of "1.1.0-rc.1", would open a gap inside the name.

/** Characters at the end that always stay visible. */
export const REF_TAIL_CHARS = 5;
/** Characters at the start that always stay visible, on names long enough to have them. */
export const REF_LEAD_CHARS = 3;
/** The fewest characters the shrinking middle holds, so it is wide enough to show the ellipsis. */
export const REF_MIDDLE_MIN_CHARS = 3;

export interface IRefNameParts {
	lead: string;
	middle: string;
	tail: string;
}

export function splitRefName(name: string): IRefNameParts {
	if (name.length <= REF_LEAD_CHARS + REF_TAIL_CHARS) {
		return {lead: name, middle: '', tail: ''};
	}

	const
		head = name.slice(0, -REF_TAIL_CHARS),
		leadLength = Math.max(1, Math.min(REF_LEAD_CHARS, head.length - REF_MIDDLE_MIN_CHARS));

	return {
		lead: head.slice(0, leadLength),
		middle: head.slice(leadLength),
		tail: name.slice(-REF_TAIL_CHARS),
	};
}
