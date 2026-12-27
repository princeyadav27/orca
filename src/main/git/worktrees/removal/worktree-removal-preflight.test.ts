import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GitExecFile from '../../command-runner/git-exec-file'
import {
  assertWorktreeCleanForRemoval,
  recheckSubmoduleCheckoutBeforeForce
} from './worktree-removal-preflight'

const statusCalls = vi.hoisted((): { rows: string[]; calls: string[][] } => ({
  rows: [],
  calls: []
}))

// Git for Windows walks a junction as a directory, which a POSIX host cannot reproduce, so only status is faked.
vi.mock('../../command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsync: async (...args: Parameters<typeof actual.gitExecFileAsync>) => {
      if (args[0].includes('status')) {
        statusCalls.calls.push([...args[0]])
        return { stdout: statusCalls.rows.map((row) => `${row}\0`).join(''), stderr: '' }
      }
      return actual.gitExecFileAsync(...args)
    }
  }
})

let worktree: string

beforeEach(() => {
  statusCalls.calls = []
  worktree = mkdtempSync(join(tmpdir(), 'orca-removal-preflight-'))
  execFileSync('git', ['init', '--quiet'], { cwd: worktree })
})

afterEach(() => {
  rmSync(worktree, { recursive: true, force: true })
})

describe('assertWorktreeCleanForRemoval with tolerated shared links', () => {
  it.each([
    {
      name: 'tolerates the link row and the rows inside the link',
      rows: ['?? docs-local', '?? docs-local/f1.txt', '?? docs-local/a/b.txt'],
      blocking: []
    },
    {
      name: 'still blocks on a real untracked file next to the link rows',
      rows: ['?? docs-local/f1.txt', '?? mine.txt'],
      blocking: ['?? mine.txt']
    },
    {
      name: 'keeps tracked moves and copies together even when an origin looks like an ignored link',
      rows: [
        'RM new.ts',
        '?? docs-local/old.ts',
        'C  copy.ts',
        'a.ts',
        '?? mine.txt',
        '?? docs-local'
      ],
      blocking: ['RM ?? docs-local/old.ts -> new.ts', 'C  a.ts -> copy.ts', '?? mine.txt']
    },
    {
      name: 'matches Windows separators and a leading slash in the tolerated path',
      rows: ['?? docs-local/f1.txt'],
      blocking: [],
      links: ['\\docs-local']
    }
  ])('$name', async ({ rows, blocking, links = ['docs-local'] }) => {
    statusCalls.rows = rows
    const check = assertWorktreeCleanForRemoval(worktree, false, { ignoredUntrackedPaths: links })
    await (blocking.length === 0
      ? expect(check).resolves.toBeUndefined()
      : expect(check).rejects.toMatchObject({ stdout: blocking.join('\n') }))
  })
})

describe('worktree removal stat checks', () => {
  it('overrides core.checkStat and core.trustctime in preflight and submodule recheck status calls', async () => {
    statusCalls.rows = []
    await assertWorktreeCleanForRemoval(worktree, false)
    await recheckSubmoduleCheckoutBeforeForce(worktree, {})

    expect(statusCalls.calls.length).toBeGreaterThanOrEqual(2)
    for (const args of statusCalls.calls) {
      expect(args).toEqual(
        expect.arrayContaining([
          '-c',
          'core.checkStat=default',
          '-c',
          'core.trustctime=true',
          'status'
        ])
      )
    }
  })
})
