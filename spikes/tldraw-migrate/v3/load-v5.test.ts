// Reverse check: does a tldraw 5.6.2 snapshot load in tldraw 3.15.6?
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadSnapshot } from 'tldraw'
import { test } from 'vitest'
import { makeEditor, makeStore } from './editor'

const file = join(__dirname, '..', 'fixtures', 'v5-snapshot.json')

test.skipIf(!existsSync(file))('load v5 snapshot in v3', () => {
	const v5 = JSON.parse(readFileSync(file, 'utf8'))
	const tryIt = (name: string, fn: () => void) => {
		try {
			fn()
			console.log(name, 'loaded without error')
		} catch (e) {
			console.log(name, 'error:', String(e))
		}
	}
	tryIt('loadSnapshot(editor.store, v5-snapshot)', () => loadSnapshot(makeEditor().store, v5))
	tryIt('createTLStore({snapshot: v5 document})', () => makeStore(v5.document))
	const editor = makeEditor()
	const result = editor.store.schema.migrateStoreSnapshot(v5.document)
	console.log('schema.migrateStoreSnapshot result', JSON.stringify(result.type === 'success' ? 'success' : result))
})
