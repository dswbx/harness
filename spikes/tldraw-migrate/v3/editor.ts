// Headless tldraw 3.15.6 editor, set up like tldraw's own src/test/TestEditor.ts.
import {
	BaseBoxShapeUtil,
	Editor,
	type RecordProps,
	T,
	type TLBaseShape,
	type TLMeasureTextOpts,
	type TLStoreSnapshot,
	createShapePropsMigrationIds,
	createShapePropsMigrationSequence,
	createTLStore,
	defaultAddFontsFromNode,
	defaultBindingUtils,
	defaultShapeTools,
	defaultShapeUtils,
	defaultTools,
	registerDefaultSideEffects,
	tipTapDefaultExtensions,
} from 'tldraw'

// --- our custom shape, 3.x style ---

export type HarnessCardShape = TLBaseShape<
	'harness-card',
	{ w: number; h: number; artifactId: string; title: string }
>

// Sequence id is `com.tldraw.shape.harness-card`. v5 must keep these ids.
export const harnessCardVersions = createShapePropsMigrationIds('harness-card', {
	AddTitle: 1,
	AddArtifactId: 2,
})

export const harnessCardMigrations = createShapePropsMigrationSequence({
	sequence: [
		{
			id: harnessCardVersions.AddTitle,
			up(props) {
				props.title = ''
			},
			down(props) {
				delete props.title
			},
		},
		{
			id: harnessCardVersions.AddArtifactId,
			up(props) {
				props.artifactId = ''
			},
			down(props) {
				delete props.artifactId
			},
		},
	],
})

export class HarnessCardShapeUtil extends BaseBoxShapeUtil<HarnessCardShape> {
	static override type = 'harness-card' as const
	static override props: RecordProps<HarnessCardShape> = {
		w: T.number,
		h: T.number,
		artifactId: T.string,
		title: T.string,
	}
	static override migrations = harnessCardMigrations

	getDefaultProps(): HarnessCardShape['props'] {
		return { w: 240, h: 160, artifactId: '', title: '' }
	}
	component() {
		return null
	}
	indicator() {
		return null
	}
}

// --- headless editor ---

const shapeUtils = [...defaultShapeUtils, HarnessCardShapeUtil]
const bindingUtils = [...defaultBindingUtils]

export function makeStore(snapshot?: TLStoreSnapshot) {
	return createTLStore({ shapeUtils, bindingUtils, snapshot })
}

export function makeEditor(store = makeStore()) {
	const elm = document.createElement('div')
	const bounds = { x: 0, y: 0, top: 0, left: 0, width: 1080, height: 720, bottom: 720, right: 1080 }
	elm.tabIndex = 0
	elm.getBoundingClientRect = () => bounds as DOMRect
	document.body.appendChild(elm)

	const editor = new Editor({
		store,
		shapeUtils,
		bindingUtils,
		tools: [...defaultTools, ...defaultShapeTools],
		getContainer: () => elm,
		initialState: 'select',
		textOptions: {
			addFontsFromNode: defaultAddFontsFromNode,
			tipTapConfig: { extensions: tipTapDefaultExtensions },
		},
	})

	// happy-dom has no layout. Fake text size like TestEditor does.
	editor.textMeasure.measureText = (text: string, opts: TLMeasureTextOpts) => {
		const breaks = text.split('\n')
		const longest = breaks.reduce((a, c) => (c.length > a.length ? c : a), '')
		const w = longest.length * (opts.fontSize / 2)
		return {
			x: 0,
			y: 0,
			w: opts.maxWidth === null ? w : Math.max(w, opts.maxWidth),
			h:
				(opts.maxWidth === null ? breaks.length : Math.ceil(w / opts.maxWidth) + breaks.length) *
				opts.fontSize,
			scrollWidth: 0,
		}
	}
	editor.textMeasure.measureHtml = (html: string, opts: TLMeasureTextOpts) =>
		editor.textMeasure.measureText(
			html.split('</p><p dir="auto">').join('\n').replace(/<[^>]+>/g, ''),
			opts
		)
	editor.textMeasure.measureTextSpans = (text, opts) => {
		const box = editor.textMeasure.measureText(text, {
			...opts,
			maxWidth: opts.width,
			padding: `${opts.padding}px`,
		})
		return [{ box, text }]
	}
	registerDefaultSideEffects(editor)
	return editor
}
