<template>
	<div class="system-raw-editor" :class="{ disabled, 'multi-line': isMultiLine }">
		<div ref="codemirrorEl"></div>
	</div>
</template>

<script lang="ts" setup>
import { useWindowSize } from '@/composables/use-window-size';
import { getStringifiedValue } from '@/utils/get-stringified-value';
import { keepFlowSecretReference } from '@/utils/keep-flow-secret-reference';
import { parseJSON } from '@cairncms/utils';
import CodeMirror from 'codemirror';
import 'codemirror/addon/mode/simple';
import { isEqual } from 'lodash';
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { mustacheMode } from './mustacheMode';

const props = withDefaults(
	defineProps<{
		value?: unknown;
		autofocus?: boolean;
		disabled?: boolean;
		type?: string;
		language?: string;
		placeholder?: string;
	}>(),
	{
		value: undefined,
		autofocus: false,
		disabled: false,
		type: undefined,
		placeholder: undefined,
		language: 'mustache',
	}
);

const emit = defineEmits(['input']);

const { t } = useI18n();

// Typing passes through invalid JSON, so the value as opened decides how edits save.
const openedValue = props.value;

const { width } = useWindowSize();

const codemirrorEl = ref<HTMLTextAreaElement | null>();
let codemirror: CodeMirror.Editor | null;
let previousContent: string | null = null;
let pendingEcho: { value: unknown } | null = null;

const isMultiLine = computed(() => ['text', 'json'].includes(props.type!));

const isObjectLike = computed(
	() => props.type === 'json' || props.type === 'csv' || props.type?.startsWith('geometry') === true
);

function displayText(value: unknown): string {
	return typeof value === 'string' ? value : getStringifiedValue(value, isObjectLike.value);
}

function emitValue(value: unknown) {
	pendingEcho = { value };
	emit('input', value);
}

function parsedOrText(content: string): unknown {
	try {
		const parsed = parseJSON(content);
		return props.type === 'json' && typeof parsed === 'string' ? content : parsed;
	} catch {
		return content;
	}
}

onMounted(async () => {
	if (codemirrorEl.value) {
		CodeMirror.defineSimpleMode('mustache', mustacheMode);

		codemirror = CodeMirror(codemirrorEl.value, {
			mode: props.language,
			value: displayText(props.value),
			tabSize: 0,
			autoRefresh: true,
			indentUnit: 4,
			styleActiveLine: true,
			highlightSelectionMatches: { showToken: /\w/, annotateScrollbar: true, delay: 100 },
			matchBrackets: true,
			showCursorWhenSelecting: true,
			lineWiseCopyCut: false,
			theme: 'default',
			scrollbarStyle: isMultiLine.value ? 'native' : 'null',
			extraKeys: { Ctrl: 'autocomplete' },
			cursorBlinkRate: props.disabled ? -1 : 530,
			placeholder: props.placeholder !== undefined ? props.placeholder : t('raw_editor_placeholder'),
			readOnly: readOnly.value,
		});

		// prevent new lines for single lines
		if (!isMultiLine.value) {
			codemirror.on('beforeChange', function (_doc, { origin, text, cancel, update }) {
				const typedNewLine = origin === '+input' && typeof text === 'object' && text.join('') === '';
				if (typedNewLine) return cancel();

				const pastedNewLine = origin === 'paste' && typeof text === 'object' && text.length > 1;

				if (pastedNewLine) {
					const newText = text.join(' ');
					if (!update) return;
					return update(undefined, undefined, [newText]);
				}

				return null;
			});
		}

		codemirror.on('change', (doc, { origin }) => {
			const content = doc.getValue();

			// prevent duplicate emits with same content
			if (content === previousContent) return;
			previousContent = content;

			if (origin === 'setValue') return;

			if (content === '') {
				emitValue(null);
			} else {
				emitValue(isObjectLike.value ? parsedOrText(content) : keepFlowSecretReference(openedValue, content));
			}
		});
	}
});

const readOnly = computed(() => {
	if (width.value < 600) {
		// mobile requires 'nocursor' to avoid bringing up the keyboard
		return props.disabled ? 'nocursor' : false;
	} else {
		// desktop cannot use 'nocursor' as it prevents copy/paste
		return props.disabled;
	}
});

watch(
	() => props.disabled,
	(disabled) => {
		codemirror?.setOption('readOnly', readOnly.value);
		codemirror?.setOption('cursorBlinkRate', disabled ? -1 : 530);
	},
	{ immediate: true }
);

watch(
	() => props.value,
	(value) => {
		const echo = pendingEcho;
		pendingEcho = null;

		if (echo && isEqual(value, echo.value)) return;

		const text = displayText(value);
		if (codemirror && codemirror.getValue() !== text) codemirror.setValue(text);
	}
);
</script>

<style lang="scss" scoped>
.system-raw-editor {
	position: relative;
	height: var(--input-height);
	min-height: var(--input-height);
	border-radius: var(--border-radius);

	:deep(.CodeMirror) {
		width: 100%;
		line-height: 1.125rem;
		padding: var(--input-padding);

		.cm-tag {
			color: var(--foreground-subdued);
		}

		.cm-variable-2 {
			color: var(--secondary);
		}
	}

	:deep(.CodeMirror),
	:deep(.CodeMirror-scroll) {
		max-height: var(--input-height);
	}

	&.multi-line {
		height: auto;

		:deep(.CodeMirror),
		:deep(.CodeMirror-scroll) {
			max-height: 30rem;
		}

		:deep(.CodeMirror-scroll) {
			padding-bottom: 0;
		}
	}
}
</style>
