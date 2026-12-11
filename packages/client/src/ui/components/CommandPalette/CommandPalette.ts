import {defineComponent, nextTick} from 'vue';
import {NModal, NInput} from 'naive-ui';
import Icon from '@/ui/components/Icon.vue';
import {useCommands} from '@/composables/useCommands';
import type {ICommand, IPaletteRequest, ISubItem} from '@/composables/useCommands';

const MAX_RESULTS = 10;

const {allCommands, paletteOpen, paletteRequest, executeCommand, closePalette} = useCommands();

export default defineComponent({
	components: {NModal, NInput, Icon},

	data() {
		return {
			query: '',
			activeIndex: 0,
			activeCommand: null as ICommand | null,
			subItems: [] as Array<ISubItem>,
		};
	},

	computed: {
		paletteOpen(): boolean {
			return paletteOpen.value;
		},

		paletteRequest(): IPaletteRequest {
			return paletteRequest.value;
		},

		inputPlaceholder(): string {
			if (this.activeCommand) {
				return `${this.activeCommand.label}: type to filter…`;
			}

			return 'Type a command…';
		},

		filteredCommands(): Array<ICommand> {
			const q = this.query.toLowerCase().trim();

			if (!q) {
				return allCommands.value.slice(0, MAX_RESULTS);
			}

			return allCommands.value
				.filter(cmd => cmd.label.toLowerCase().includes(q))
				.sort((a, b) => {
					const aLabel = a.label.toLowerCase();
					const bLabel = b.label.toLowerCase();
					const aScore = aLabel.startsWith(q) ? 2 : 1;
					const bScore = bLabel.startsWith(q) ? 2 : 1;

					if (bScore !== aScore) {
						return bScore - aScore;
					}

					const aPriority = a.priority ?? 0;
					const bPriority = b.priority ?? 0;

					if (bPriority !== aPriority) {
						return bPriority - aPriority;
					}

					return aLabel.localeCompare(bLabel);
				})
				.slice(0, MAX_RESULTS);
		},
	},

	watch: {
		// Every request starts over, also on an open palette: ⌘O from the command list goes
		// straight to the "Open repo" list.
		paletteRequest(request: IPaletteRequest): void {
			this.query = '';
			this.activeIndex = 0;
			this.activeCommand = null;
			this.subItems = [];

			const cmd = request.commandId ? allCommands.value.find(c => c.id === request.commandId) : undefined;

			if (cmd?.getItems && this.isCommandEnabled(cmd)) {
				this.activeCommand = cmd;
				this.subItems = cmd.getItems('');
			}

			nextTick(() => {
				const input = this.$refs['inputRef'] as {focus?: () => void} | undefined;
				input?.focus?.();
			});
		},

		query(q: string): void {
			if (this.activeCommand?.getItems) {
				this.subItems = this.activeCommand.getItems(q);
				this.activeIndex = 0;
			}
		},
	},

	methods: {
		isCommandEnabled(cmd: ICommand): boolean {
			return cmd.isEnabled?.() ?? true;
		},

		onQueryUpdate(value: string): void {
			this.query = value;
			if (!this.activeCommand) {
				this.activeIndex = 0;
			}
		},

		onItemHover(index: number): void {
			this.activeIndex = index;
		},

		onItemClick(cmd: ICommand): void {
			if (!this.isCommandEnabled(cmd)) {
				return;
			}

			if (cmd.getItems) {
				this.activeCommand = cmd;
				this.query = '';
				this.subItems = cmd.getItems('');
				this.activeIndex = 0;
				nextTick(() => {
					const input = this.$refs['inputRef'] as {focus?: () => void} | undefined;
					input?.focus?.();
				});
				return;
			}

			executeCommand(cmd.id);
			closePalette();
		},

		onSubItemClick(item: ISubItem): void {
			item.action();
			closePalette();
			this.activeCommand = null;
		},

		onModalUpdate(show: boolean): void {
			if (!show) {
				closePalette();
				this.query = '';
				this.activeCommand = null;
				this.subItems = [];
			}
		},

		onKeydown(event: KeyboardEvent): void {
			const listLength = this.activeCommand ? this.subItems.length : this.filteredCommands.length;

			if (event.key === 'ArrowDown') {
				event.preventDefault();
				this.activeIndex = Math.min(this.activeIndex + 1, listLength - 1);
				return;
			}

			if (event.key === 'ArrowUp') {
				event.preventDefault();
				this.activeIndex = Math.max(this.activeIndex - 1, 0);
				return;
			}

			if (event.key === 'Enter') {
				// Closing the palette hands focus back to whatever had it before; an Enter left to
				// its default would then press that element (a toolbar button, say).
				event.preventDefault();

				if (this.activeCommand) {
					const item = this.subItems[this.activeIndex];

					if (item) {
						this.onSubItemClick(item);
					}

					return;
				}

				const cmd = this.filteredCommands[this.activeIndex];

				if (cmd && this.isCommandEnabled(cmd)) {
					this.onItemClick(cmd);
				}

				return;
			}

			if (event.key === 'Escape') {
				if (this.activeCommand) {
					this.activeCommand = null;
					this.query = '';
					this.subItems = [];
					this.activeIndex = 0;
					return;
				}

				closePalette();
			}
		},
	},
});
