-- scripts/reset-testing-database.sql
-- Safe reset of the Provider Credentialing testing installation database.
-- Target database: credentialing (inside providercredentialing-postgres-1)

BEGIN;

-- Temporarily disable triggers on audit_logs to allow clean truncate of test logs
ALTER TABLE audit_logs DISABLE TRIGGER ALL;

TRUNCATE TABLE
    audit_logs,
    user_recovery_codes,
    user_sessions,
    notification_preferences,
    notifications,
    notes,
    tasks,
    verification_history,
    document_versions,
    documents,
    enrollment_follow_ups,
    enrollment_status_history,
    payer_enrollments,
    payers,
    caqh_profiles,
    state_licenses,
    dea_registrations,
    board_certifications,
    malpractice_insurance,
    provider_specialties,
    provider_locations,
    provider_organizations,
    providers,
    locations,
    organizations,
    system_settings,
    users
RESTART IDENTITY CASCADE;

-- Re-enable immutable triggers on audit_logs
ALTER TABLE audit_logs ENABLE TRIGGER ALL;

-- Ensure credential expiration rules exist
INSERT INTO credential_expiration_rules (id, credential_type, alert_days_before, created_at, updated_at)
VALUES
    (gen_random_uuid(), 'state_license', ARRAY[90, 60, 30, 14], CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'dea', ARRAY[90, 60, 30, 14], CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'board_certification', ARRAY[90, 60, 30, 14], CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'malpractice_insurance', ARRAY[90, 60, 30, 14], CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'caqh_attestation', ARRAY[90, 60, 30, 14], CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'document', ARRAY[90, 60, 30, 14], CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (credential_type) DO NOTHING;

-- Record system settings for testing fresh installation
INSERT INTO system_settings (key, value, created_at, updated_at)
VALUES
    ('is_fresh_install', 'true', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ('mfa_policy', 'mandatory', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ('bootstrap_completed', 'true', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP;

COMMIT;
