CREATE TABLE module_owners (
    installation TEXT PRIMARY KEY,
    digest TEXT NOT NULL,
    catalog INTEGER NOT NULL
);

-- Existing data lacks verified provenance. Never infer it from a later installation.
INSERT INTO module_owners
SELECT installation, '', 0 FROM module_settings
UNION SELECT installation, '', 0 FROM module_secrets;
