// Reads the shared suites in a browser and checks that every result is the
// same as in Node.
//
//   npm run test:browser [-- BROWSER]     (chromium, firefox; default chromium)

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { outcome } from './outcome.ts'

const TIMEOUT = 30_000
const ATTEMPTS = 3
const browser = process.argv[2] ?? 'chromium'
const suites = new URL('../../test-suite/', import.meta.url)

const documents: Record<string, string> = {}
for (const name of readdirSync(suites, { recursive: true, encoding: 'utf8' }).sort()) {
    if (/\.(fred|json)$/.test(name)) {
        try {
            documents[name] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(new URL(name, suites)))
        } catch {
            // Invalid UTF-8 never becomes a string, in any runtime.
        }
    }
}

const PAGE = `<!doctype html><meta charset="utf-8"><script type="module">
const send = body => fetch('/results', { method: 'POST', body: JSON.stringify(body) })
try {
    const { outcome } = await import('/test/outcome.ts')
    const documents = await (await fetch('/documents')).json()
    const results = Object.entries(documents).map(([name, text]) => [name, outcome(text)])
    await send({ agent: navigator.userAgent, results: Object.fromEntries(results) })
} catch (error) {
    await send({ error: String(error) })
}
</script>`

let report: (body: any) => void = () => {}
const server = createServer(async (request, response) => {
    const path = request.url ?? '/'
    if (path === '/') {
        response.setHeader('content-type', 'text/html').end(PAGE)
    } else if (path === '/documents') {
        response.end(JSON.stringify(documents))
    } else if (path === '/results') {
        const chunks: Buffer[] = []
        for await (const chunk of request) {
            chunks.push(chunk)
        }
        response.end()
        report(JSON.parse(Buffer.concat(chunks).toString()))
    } else if (/^\/(src|test)\/\w+\.ts$/.test(path)) {
        const source = readFileSync(new URL(`..${path}`, import.meta.url), 'utf8')
        response.setHeader('content-type', 'text/javascript').end(stripTypeScriptTypes(source))
    } else {
        response.writeHead(404).end()
    }
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`

/** Opens the page in a new browser and returns what it sends back, or
 * `undefined` when nothing arrives in time. */
async function visit (): Promise<any> {
    const profile = mkdtempSync(join(tmpdir(), 'fred-browser-'))
    const args = browser.includes('firefox')
        ? ['--headless', '--no-remote', '--profile', profile, url]
        : ['--headless=new', '--no-first-run', `--user-data-dir=${profile}`, url]
    const child = spawn(browser, args, { stdio: 'ignore' })
    const exited = new Promise<void>(resolve => child.once('close', () => resolve()))
    let timer: NodeJS.Timeout | undefined
    try {
        return await new Promise((resolve, reject) => {
            report = resolve
            child.once('error', reject)
            timer = setTimeout(() => resolve(undefined), TIMEOUT)
        })
    } finally {
        clearTimeout(timer)
        if (child.pid !== undefined) {
            child.kill('SIGKILL')
            await exited
        }
        try {
            rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        } catch {
            // A helper process of the browser may still write to its profile.
        }
    }
}

try {
    // Chromium sometimes hangs on startup, before it asks for the page.
    let body: any
    for (let attempt = 1; body === undefined && attempt <= ATTEMPTS; attempt++) {
        body = await visit()
    }
    assert.notEqual(body, undefined, `no results from ${browser}`)
    assert.equal(body.error, undefined)
    const expected = Object.fromEntries(Object.entries(documents).map(([name, text]) => [name, outcome(text)]))
    assert.notEqual(Object.keys(expected).length, 0)
    assert.deepStrictEqual(body.results, expected)
    console.log(`${Object.keys(expected).length} documents, same results as Node: ${body.agent}`)
} finally {
    server.closeAllConnections()
    server.close()
}
