import {ref} from 'vue';

const visible = ref(false);

/** Whether the projects sunburst is shown; the palette and the project manager open it. */
export function useProjectsSunburst() {
	return {
		visible,
		show: () => { visible.value = true; },
	};
}
