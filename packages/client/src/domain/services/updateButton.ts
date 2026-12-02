import type {IAvailableUpdate} from './updates';
import type {TUpdatePhase} from './updateProgress';

export interface IUpdateButton {
	label: string;
	title: string;
	/** Downloading or installing: nothing to click until it is done. */
	busy: boolean;
	failed: boolean;
}

/**
 * What the toolbar's update button says, following the update from "there is one" through the
 * download to the restart - the same steps the update notice and Settings show. Null hides it.
 */
export function updateButton(update: Readonly<IAvailableUpdate> | null, phase: TUpdatePhase): IUpdateButton | null {
	if (!update) return null;

	const {version} = update;

	if (update.install.kind === 'none') {
		return {label: `Download ${version}`, title: 'Open the download of the new version', busy: false, failed: false};
	}

	switch (phase.phase) {
		case 'downloading':
			return {
				label: phase.total
					? `Downloading ${Math.min(100, Math.round(phase.downloaded / phase.total * 100))} %`
					: 'Downloading…',
				title: `Downloading GitYak ${version}`,
				busy: true,
				failed: false,
			};
		case 'ready':
			return {label: 'Restart to update', title: `GitYak ${version} is downloaded`, busy: false, failed: false};
		case 'installing':
			return {label: 'Installing…', title: `Installing GitYak ${version}`, busy: true, failed: false};
		case 'failed':
			return {label: 'Retry update', title: phase.message, busy: false, failed: true};
		default:
			return {label: `Update to ${version}`, title: `Download and install GitYak ${version}`, busy: false, failed: false};
	}
}
