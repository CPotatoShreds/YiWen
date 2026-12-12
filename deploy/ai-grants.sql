-- Apply after Alembic as the schema owner. Create the login and its password separately.
BEGIN;
GRANT USAGE ON SCHEMA public, llm_gateway TO llm_gateway;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA llm_gateway TO llm_gateway;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA llm_gateway TO llm_gateway;
GRANT SELECT (id, username, role, deleted_at) ON users TO llm_gateway;
GRANT SELECT (user_id, session_id, revoked_at, expires_at) ON refresh_tokens TO llm_gateway;
GRANT SELECT ON characters, character_abilities, abilities, scenario_roster_revision_abilities TO llm_gateway;
GRANT UPDATE (understanding, updated_at) ON abilities TO llm_gateway;
GRANT SELECT, INSERT, UPDATE ON scenarios, scenario_rosters, scenario_challenge_runs,
    scenario_roster_progress TO llm_gateway;
GRANT SELECT, INSERT, DELETE ON scenario_roster_abilities TO llm_gateway;
GRANT SELECT, UPDATE, DELETE ON llm_settlements TO llm_gateway;
GRANT INSERT ON llm_traces TO llm_gateway;
GRANT USAGE ON SEQUENCE llm_traces_id_seq TO llm_gateway;
COMMIT;
