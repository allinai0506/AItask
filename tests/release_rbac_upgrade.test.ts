import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { HAFlowDatabase } from '../server/db/database';

const LEGACY_MIGRATION = '021_weaver_oa_config.sql';
const RBAC_MIGRATION = '022_enterprise_rbac_phase1.sql';
const STAMP = '2026-01-01T00:00:00.000Z';

function createLegacyDb(filename: string): string[] {
  const migrationsDir = path.resolve('db', 'migrations');
  const versions = fs.readdirSync(migrationsDir)
    .filter((name) => /^\d{3}_.+\.sql$/.test(name) && name <= LEGACY_MIGRATION)
    .sort();
  assert.equal(versions.at(-1), LEGACY_MIGRATION);

  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    for (const file of versions) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(file, STAMP);
    }
    db.exec(`
      INSERT INTO organizations (id, name, code, industry, strategic_goals_json)
        VALUES ('legacy-org', '合成测试机构', 'LEGACY', '测试', '[]');
      INSERT INTO departments (id, organization_id, name, code, manager_id, description)
        VALUES ('legacy-dept', 'legacy-org', '测试部门', 'LEGACY-DEPT', 'legacy-user', '');
      INSERT INTO roles (id, name, code, permissions_json, description)
        VALUES ('legacy-role', '旧部门角色', 'LEGACY-DEPT-ROLE', '[]', ''),
               ('legacy-role-alt', '旧项目角色', 'LEGACY-PROJECT-ROLE', '[]', '');
      INSERT INTO users (id, name, email, password_hash, title, department_id, role_id, initials, avatar_color, active)
        VALUES ('legacy-user', '在职样本', 'one@example.invalid', 'disabled-test-hash', '', 'legacy-dept', 'legacy-role', 'A', '', 1),
               ('legacy-user-alt', '停用样本', 'two@example.invalid', 'disabled-test-hash', '', 'legacy-dept', 'legacy-role-alt', 'B', '', 0);
      INSERT INTO role_policies (role_id, data_scope, data_scope_label, is_system, updated_at)
        VALUES ('legacy-role', 'department', '旧部门范围', 0, '${STAMP}'),
               ('legacy-role-alt', 'project', '旧项目范围', 0, '${STAMP}');
    `);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='user_roles'").get(), undefined);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    return versions;
  } finally {
    db.close();
  }
}

function upgradedState(db: HAFlowDatabase) {
  return {
    users: db.db.prepare('SELECT id, role_id, active FROM users ORDER BY id').all(),
    policies: db.db.prepare(`SELECT role_id, data_scope, data_scope_label, is_system, updated_at,
      custom_department_ids_json FROM role_policies ORDER BY role_id`).all(),
    mappings: db.db.prepare('SELECT user_id, role_id, assigned_by, assigned_at FROM user_roles ORDER BY user_id').all(),
    ledger: db.db.prepare('SELECT version, applied_at FROM schema_migrations ORDER BY version').all(),
  };
}

test('release: existing 021 database preserves primary roles and custom policies through 022 and restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitask-rbac-upgrade-'));
  const filename = path.join(dir, 'legacy.sqlite');
  const previousEnv = process.env.NODE_ENV;
  let db: HAFlowDatabase | undefined;
  try {
    const legacyVersions = createLegacyDb(filename);
    process.env.NODE_ENV = 'production';
    db = new HAFlowDatabase(filename);
    const applied = db.getAppliedMigrations();
    assert.deepEqual(applied.slice(0, legacyVersions.length), legacyVersions);
    assert.equal(applied[legacyVersions.length], RBAC_MIGRATION);
    assert.deepEqual(db.db.prepare('PRAGMA foreign_key_check').all(), []);
    const state = upgradedState(db);
    assert.deepEqual(state.users.map((row) => [row.id, row.role_id, row.active]), [
      ['legacy-user', 'legacy-role', 1],
      ['legacy-user-alt', 'legacy-role-alt', 0],
    ]);
    assert.deepEqual(state.policies.map((row) => [row.role_id, row.data_scope, row.data_scope_label,
      row.is_system, row.updated_at, row.custom_department_ids_json]), [
      ['legacy-role', 'department', '旧部门范围', 0, STAMP, '[]'],
      ['legacy-role-alt', 'project', '旧项目范围', 0, STAMP, '[]'],
    ]);
    assert.deepEqual(state.mappings.map((row) => [row.user_id, row.role_id, row.assigned_by]), [
      ['legacy-user', 'legacy-role', 'migration-022'],
      ['legacy-user-alt', 'legacy-role-alt', 'migration-022'],
    ]);
    assert.ok(state.mappings.every((row) => typeof row.assigned_at === 'string' && row.assigned_at.length > 0));
    assert.ok(state.ledger.slice(0, legacyVersions.length).every((row) => row.applied_at === STAMP));
    db.close();
    db = new HAFlowDatabase(filename);
    assert.deepEqual(upgradedState(db), state, 'subsequent startup must not replay migrations or duplicate mappings');
    assert.deepEqual(db.db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db?.close();
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
