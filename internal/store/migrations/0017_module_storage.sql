CREATE TABLE module_settings (
    installation TEXT PRIMARY KEY,
    document TEXT NOT NULL CHECK (json_type(document) = 'object')
);

CREATE TABLE module_secrets (
    installation TEXT NOT NULL,
    name TEXT NOT NULL,
    ciphertext BLOB NOT NULL,
    PRIMARY KEY (installation, name)
);
