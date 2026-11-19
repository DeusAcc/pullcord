// Forge SQL schema. Each entry runs once per installation, in order (migrationRunner tracks applied names).
// Never edit an applied migration: add a new one. Times are ISO strings (VARCHAR(30)), which sort correctly.

export const MIGRATIONS = [
  [
    'v001_app_meta',
    `CREATE TABLE IF NOT EXISTS app_meta (
      k VARCHAR(64) NOT NULL PRIMARY KEY,
      v TEXT NOT NULL,
      updated_at VARCHAR(30) NOT NULL
    )`,
  ],
  [
    'v002_plant_lines',
    `CREATE TABLE IF NOT EXISTS plant_lines (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0
    )`,
  ],
  [
    'v003_stations',
    `CREATE TABLE IF NOT EXISTS stations (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      line_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      position INT NOT NULL DEFAULT 0,
      is_demo TINYINT(1) NOT NULL DEFAULT 0
    )`,
  ],
  [
    'v004_causes',
    `CREATE TABLE IF NOT EXISTS causes (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      label VARCHAR(255) NOT NULL,
      color VARCHAR(16) NULL,
      procedure_text TEXT NULL,
      confluence_page_id VARCHAR(32) NULL,
      position INT NOT NULL DEFAULT 0,
      is_demo TINYINT(1) NOT NULL DEFAULT 0
    )`,
  ],
  [
    // active_station = station id while the alarm is open/acknowledged, NULL afterwards: the UNIQUE index makes
    // "one active alarm per station" hold even for two simultaneous taps.
    'v005_alarms',
    `CREATE TABLE IF NOT EXISTS alarms (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      station_id VARCHAR(64) NOT NULL,
      line_id VARCHAR(64) NOT NULL,
      cause_id VARCHAR(64) NOT NULL,
      state VARCHAR(16) NOT NULL,
      level INT NOT NULL DEFAULT 0,
      seq INT NOT NULL,
      opened_at VARCHAR(30) NOT NULL,
      acked_at VARCHAR(30) NULL,
      resolved_at VARCHAR(30) NULL,
      opened_by VARCHAR(128) NULL,
      acked_by VARCHAR(128) NULL,
      resolved_by VARCHAR(128) NULL,
      note TEXT NULL,
      minutes DECIMAL(10,1) NULL,
      issue_key VARCHAR(40) NULL,
      active_station VARCHAR(64) NULL,
      is_demo TINYINT(1) NOT NULL DEFAULT 0,
      UNIQUE KEY uq_active_station (active_station)
    )`,
  ],
  ['v006_alarms_state_idx', 'CREATE INDEX IF NOT EXISTS idx_alarms_state ON alarms (state, opened_at)'],
  ['v007_alarms_station_idx', 'CREATE INDEX IF NOT EXISTS idx_alarms_station ON alarms (station_id, opened_at)'],
  ['v008_alarms_opened_idx', 'CREATE INDEX IF NOT EXISTS idx_alarms_opened ON alarms (opened_at, line_id)'],
  [
    // Append-only history. The (alarm_id, seq) primary key rejects a concurrent change with the same seq.
    'v009_alarm_events',
    `CREATE TABLE IF NOT EXISTS alarm_events (
      alarm_id VARCHAR(64) NOT NULL,
      seq INT NOT NULL,
      action VARCHAR(16) NOT NULL,
      from_state VARCHAR(16) NULL,
      to_state VARCHAR(16) NOT NULL,
      level INT NOT NULL DEFAULT 0,
      at VARCHAR(30) NOT NULL,
      actor VARCHAR(128) NULL,
      note TEXT NULL,
      PRIMARY KEY (alarm_id, seq)
    )`,
  ],
  // A cause removed in the layout editor is archived when stops already use it, so history keeps its label.
  ['v010_causes_archived', 'ALTER TABLE causes ADD COLUMN IF NOT EXISTS archived TINYINT(1) NOT NULL DEFAULT 0'],
];
