-- SILVER.PEOPLE: one typed row per player from the reconciled legacy batch.
CREATE OR REPLACE TABLE SILVER.PEOPLE AS
SELECT
    TRIM(PLAYERID)                                    AS PLAYER_ID,
    NULLIF(TRIM(BBREFID), '')                         AS BBREF_ID,
    NULLIF(TRIM(RETROID), '')                         AS RETRO_ID,
    TRIM(NAMEFIRST)                                   AS NAME_FIRST,
    TRIM(NAMELAST)                                    AS NAME_LAST,
    TRIM(NAMEGIVEN)                                   AS NAME_GIVEN,
    TRY_CAST(BIRTHDATE AS DATE)                       AS BIRTH_DATE,
    TRY_CAST(BIRTHYEAR AS INTEGER)                    AS BIRTH_YEAR,
    BIRTHCITY                                         AS BIRTH_CITY,
    BIRTHSTATE                                        AS BIRTH_STATE,
    BIRTHCOUNTRY                                      AS BIRTH_COUNTRY,
    TRY_CAST(DEATHDATE AS DATE)                       AS DEATH_DATE,
    TRY_CAST(HEIGHT AS INTEGER)                       AS HEIGHT_IN,
    TRY_CAST(WEIGHT AS INTEGER)                       AS WEIGHT_LB,
    UPPER(BATS)                                       AS BATS,
    UPPER(THROWS)                                     AS THROWS,
    TRY_CAST(DEBUT AS DATE)                           AS DEBUT_DATE,
    TRY_CAST(FINALGAME AS DATE)                       AS FINAL_GAME_DATE,
    _BATCH_ID                                         AS SOURCE_BATCH_ID
FROM BRONZE.LAHMAN_PEOPLE
WHERE _BATCH_ID = '{{batch_id}}'
QUALIFY ROW_NUMBER() OVER (PARTITION BY TRIM(PLAYERID) ORDER BY _SOURCE_ROW DESC) = 1;
