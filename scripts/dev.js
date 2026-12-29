import 'dotenv/config'
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

const apiPort = Number(process.env.PORT || 3001)
const apiHost =
  process.env.HOST && process.env.HOST !== '0.0.0.0'
    ? process.env.HOST
    : '127.0.0.1'
const children = new Set()
let stopping = false

function stopChildren(signal = 'SIGTERM') {
  if (stopping) return
  stopping = true
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  }
}

function handleChildExit(code) {
  if (stopping) return
  process.exitCode = code ?? 1
  stopChildren()
}

function startChild(args, label) {
  const child = spawn(process.execPath, args, { stdio: 'inherit' })
  children.add(child)
  child.on('error', (error) => {
    console.error(`Could not start ${label}:`, error)
    process.exitCode = 1
    stopChildren()
  })
  child.on('exit', (code) => handleChildExit(code))
  return child
}

process.on('SIGINT', () => {
  process.exitCode = 0
  stopChildren('SIGINT')
})
process.on('SIGTERM', () => {
  process.exitCode = 0
  stopChildren('SIGTERM')
})

const api = startChild([path.resolve('server/index.js')], 'API server')

async function startFrontendWhenApiIsReady() {
  const deadline = Date.now() + 15000
  const healthUrl = `http://${apiHost}:${apiPort}/api/health`

  while (Date.now() < deadline && !stopping && api.exitCode === null) {
    try {
      const response = await fetch(healthUrl)
      if (response.ok) {
        const health = await response.json()
        if (health.status === 'ok' && !stopping && api.exitCode === null) {
          startChild([
            path.resolve('node_modules/vite/bin/vite.js'),
            ...process.argv.slice(2),
          ], 'Vite')
          return
        }
      }
    } catch {
      // The API may need a moment to bind its configured port.
    }
    await delay(250)
  }

  if (!stopping) {
    console.error(`The API did not become healthy at ${healthUrl}.`)
    process.exitCode = 1
    stopChildren()
  }
}

startFrontendWhenApiIsReady()
