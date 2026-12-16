// What `browser.ts` compares: the result of reading and writing a document,
// computed in Node and in the browser.

import { parse, stringify } from '../src/index.ts'
import { toEnvelope } from './envelope.ts'

export function outcome (text: string): string {
    try {
        const value = parse(text, { integers: 'bigint' })
        return `${toEnvelope(value)}\n${stringify(value, null, 2)}\n${stringify(parse(text))}`
    } catch (error) {
        // The message of `JSON.parse` never gets here: `parse` tries FRED next.
        return String(error)
    }
}
