import sqlite3InitModule, { type Database, type Sqlite3Static, type BindableValue } from '@sqlite.org/sqlite-wasm'

export class LocalStudyDatabase {
  private sqlite3: Sqlite3Static | null = null
  private db: Database | null = null
  protectedMode = localStorage.getItem('study-protected') === 'on'
  readonly reserved = new Set<string>()
  hidden(uid:string) { return this.protectedMode && this.reserved.has(uid) }
  ordinary<T extends {case_uid:string}>(rows:T[]) { return rows.filter(r => !this.hidden(r.case_uid)) }

  async open(bytes: ArrayBuffer): Promise<void> {
    if (bytes.byteLength < 100 || new TextDecoder().decode(bytes.slice(0, 16)) !== 'SQLite format 3\0') throw new Error('文件不是完整的 SQLite 数据库')
    this.close()
    const sqlite3 = await sqlite3InitModule()
    const db = new sqlite3.oo1.DB()
    const pointer = sqlite3.wasm.allocFromTypedArray(bytes)
    try {
      const flags = sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_READONLY
      db.checkRc(sqlite3.capi.sqlite3_deserialize(db.pointer!, 'main', pointer, bytes.byteLength, bytes.byteLength, flags))
      const requiredTables = ['cases', 'charts', 'training_cards', 'learning_rules']
      const tables = db.exec({
        sql: "SELECT name FROM sqlite_master WHERE type='table'",
        rowMode: 0,
        returnValue: 'resultRows',
      }) as string[]
      const missingTables = requiredTables.filter((name) => !tables.includes(name))
      if (missingTables.length) throw new Error(`缺少必要数据表：${missingTables.join('、')}`)
      const version = db.selectValue("SELECT value FROM metadata WHERE key='schema_version'")
      if (version !== '2.3.0') throw new Error('学习库版本不兼容，请使用 2.3.0 版资料库')
      const required = {
        cases: 'case_uid,printed_label,title,gender,day_pillar,day_stem,chart_count,section_index,body,detail,methods,topics,has_detail',
        charts: 'chart_id,case_uid,chart_type,chart_index,gender,day_stem,year_pillar,month_pillar,day_pillar,hour_pillar',
        tags: 'tag,kind,case_uid', training_modules: 'module_id,sequence,title,objective',
        training_cards: 'case_uid,module_id,sequence,training_mode,prompts_json,checkpoints_json,teacher_chain_json,outcome_status,outcome_summary,focus,caution,evidence_lens',
        learning_rules: 'rule_id,family_id,statement,sequence,status,scope,prediction,version,prerequisites_json,boundary_conditions_json,competing_explanations_json',
        rule_families: 'family_id,sequence,title,question,boundary', rule_relation_types: 'name,code', rule_timing_types: 'name,code',
        rule_holdouts: 'rule_id,case_uid,holdout_index', rule_case_evidence: 'rule_id,case_uid,evidence_index,source_text,relation,timing,source_locator,note,source_kind',
      }
      for (const [table, columns] of Object.entries(required)) {
        if (!tables.includes(table) || !db.selectArray(`SELECT ${columns} FROM ${table} LIMIT 1`)) throw new Error(`资料表缺失或为空：${table}`)
      }
      if (db.selectValue('PRAGMA quick_check') !== 'ok' || db.selectArray('PRAGMA foreign_key_check') ||
        db.selectValue('SELECT count(*) FROM cases') !== Number(db.selectValue("SELECT value FROM metadata WHERE key='case_sections'"))) throw new Error('学习库未通过完整性检查')
    } catch (error) {
      try { db.close() } catch { sqlite3.wasm.dealloc(pointer) }
      throw error
    }
    this.sqlite3 = sqlite3
    this.db = db
    this.reserved.clear()
    this.query<{case_uid:string}>('SELECT case_uid FROM rule_holdouts').forEach(r=>this.reserved.add(r.case_uid))
  }

  query<T extends Record<string, unknown>>(sql: string, bind: readonly BindableValue[] = []): T[] {
    if (!this.db) throw new Error('数据库尚未载入。')
    return this.db.exec({
      sql,
      bind,
      rowMode: 'object',
      returnValue: 'resultRows',
    }) as T[]
  }

  value<T = string>(sql: string, bind: readonly BindableValue[] = []): T | undefined {
    if (!this.db) throw new Error('数据库尚未载入。')
    const rows = this.db.exec({
      sql,
      bind,
      rowMode: 0,
      returnValue: 'resultRows',
    })
    return rows[0] as T | undefined
  }

  metadata(): Record<string, string> {
    return Object.fromEntries(this.query<{ key: string; value: string }>('SELECT key, value FROM metadata').map((row) => [row.key, row.value]))
  }

  close(): void {
    if (this.db) this.db.close()
    this.db = null
    this.sqlite3 = null
  }
}
