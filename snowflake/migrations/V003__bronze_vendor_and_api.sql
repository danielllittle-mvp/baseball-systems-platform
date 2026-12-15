-- V003: BRONZE tables for the external vendor ID feed and the MLB Stats API.

-- Chadwick Bureau register: daily vendor drop mapping a person across providers.
CREATE TABLE IF NOT EXISTS BRONZE.CHADWICK_PEOPLE (
  KEY_PERSON       VARCHAR,
  KEY_UUID         VARCHAR,
  KEY_MLBAM        VARCHAR,
  KEY_RETRO        VARCHAR,
  KEY_BBREF        VARCHAR,
  KEY_FANGRAPHS    VARCHAR,
  NAME_LAST        VARCHAR,
  NAME_FIRST       VARCHAR,
  NAME_GIVEN       VARCHAR,
  BIRTH_YEAR       VARCHAR,
  BIRTH_MONTH      VARCHAR,
  BIRTH_DAY        VARCHAR,
  MLB_PLAYED_FIRST VARCHAR,
  MLB_PLAYED_LAST  VARCHAR,
  _FEED_DATE       DATE,
  _BATCH_ID        VARCHAR(20),
  _SOURCE_FILE     VARCHAR(500),
  _SOURCE_ROW      NUMBER(38,0),
  _LOADED_AT       TIMESTAMP_NTZ
) COMMENT = 'Raw vendor drop: Chadwick register people file, one batch per feed date';

-- MLB Stats API roster payloads, kept as JSON exactly as returned.
CREATE TABLE IF NOT EXISTS BRONZE.MLB_ROSTER_RAW (
  TEAM_ID      NUMBER(10,0)  NOT NULL,
  ROSTER_TYPE  VARCHAR(30)   NOT NULL,
  ROSTER_DATE  DATE          NOT NULL,
  PAYLOAD      VARIANT       NOT NULL,
  _BATCH_ID    VARCHAR(20),
  _SOURCE_FILE VARCHAR(500),
  _LOADED_AT   TIMESTAMP_NTZ
) COMMENT = 'Raw MLB Stats API roster responses (JSON), one row per team, roster type, and date';
