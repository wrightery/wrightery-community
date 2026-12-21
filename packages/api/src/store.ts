import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

export type Agent = { id: string; name: string; instructions: string }
type Draft = Omit<Agent, 'id'>

// Each local database has one permanent installation identity.
export function openStore(directory: string, organizationId: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'agents.sqlite'))
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS installation (
        slot INTEGER PRIMARY KEY CHECK (slot = 1), organization TEXT NOT NULL
      );
    `)
    db.prepare('INSERT OR IGNORE INTO installation VALUES (1, ?)').run(organizationId)
    const installation = db.prepare('SELECT organization FROM installation WHERE slot=1').get()
    if (installation?.organization !== organizationId) throw Error('Installation already bound')
    db.exec(`CREATE TABLE IF NOT EXISTS agents (
      owner TEXT NOT NULL, id TEXT PRIMARY KEY, name TEXT NOT NULL, instructions TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS member_agents ON agents(owner, id);`)
  } catch (error) {
    db.close()
    throw error
  }

  function get(owner: string, id: string) {
    return db.prepare('SELECT id,name,instructions FROM agents WHERE owner=? AND id=?')
      .get(owner, id) as Agent | undefined
  }

  return {
    close: () => db.close(),
    get,
    list(owner: string, after: string, limit: number, query: string) {
      const rows = db.prepare(`SELECT id,name,instructions FROM agents
        WHERE owner=? AND id>? AND instr(lower(name),lower(?))>0 ORDER BY id LIMIT ?`)
        .all(owner, after, query, limit + 1) as Agent[]
      const agents = rows.slice(0, limit)
      return { agents, next: rows.length > limit ? agents.at(-1)!.id : null }
    },
    add(owner: string, draft: Draft) {
      const id = randomUUID()
      db.prepare('INSERT INTO agents(owner,id,name,instructions) VALUES (?,?,?,?)')
        .run(owner, id, draft.name, draft.instructions)
      return { id, ...draft }
    },
    update(owner: string, id: string, draft: Partial<Draft>) {
      return db.prepare(`UPDATE agents SET name=coalesce(?,name), instructions=coalesce(?,instructions)
        WHERE owner=? AND id=? RETURNING id,name,instructions`)
        .get(draft.name ?? null, draft.instructions ?? null, owner, id)
    },
    remove(owner: string, id: string) {
      return db.prepare('DELETE FROM agents WHERE owner=? AND id=?').run(owner, id).changes === 1
    },
  }
}
