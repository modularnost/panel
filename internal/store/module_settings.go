package store

import (
	"context"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
)

func ModuleCipher(root []byte) (cipher.AEAD, error) {
	if len(root) != 32 {
		return nil, errors.New("module encryption requires a 32-byte key")
	}
	key, err := hkdf.Key(sha256.New, root, nil, "modularnost/module-secrets/v1", 32)
	if err != nil {
		return nil, err
	}
	return RegistryCipher(key)
}

func (d *DB) ModuleSettings(ctx context.Context, id string) (json.RawMessage, error) {
	var doc string
	err := d.QueryRowContext(ctx, "SELECT document FROM module_settings WHERE installation=?", id).Scan(&doc)
	if errors.Is(err, sql.ErrNoRows) {
		return json.RawMessage("{}"), nil
	}
	return json.RawMessage(doc), err
}

func (d *DB) SaveModuleSettings(ctx context.Context, owner ModuleOwner, doc json.RawMessage) error {
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := owner.record(ctx, tx); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO module_settings (installation, document) VALUES (?, ?)
 ON CONFLICT(installation) DO UPDATE SET document=excluded.document`, owner.ID(), string(doc))
	if err != nil {
		return err
	}
	return tx.Commit()
}

var ErrModuleSecretUnavailable = errors.New("module secret unavailable")

func (d *DB) ModuleSecret(ctx context.Context, id, name string, c cipher.AEAD) (string, error) {
	if c == nil {
		return "", ErrModuleSecretUnavailable
	}
	var sealed []byte
	err := d.QueryRowContext(ctx, "SELECT ciphertext FROM module_secrets WHERE installation=? AND name=?", id, name).Scan(&sealed)
	if err != nil {
		return "", err
	}
	value, err := c.Open(nil, nil, sealed, []byte(id+"\x00"+name))
	if err != nil {
		return "", ErrModuleSecretUnavailable
	}
	return string(value), nil
}

// Verify the previous value in the same transaction before replacing or deleting it.
func (d *DB) SetModuleSecret(ctx context.Context, owner ModuleOwner, name string, value *string, c cipher.AEAD) error {
	if c == nil {
		return ErrModuleSecretUnavailable
	}
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	id := owner.ID()
	aad := []byte(id + "\x00" + name)
	var old []byte
	err = tx.QueryRowContext(ctx, "SELECT ciphertext FROM module_secrets WHERE installation=? AND name=?", id, name).Scan(&old)
	if err == nil {
		if _, err = c.Open(nil, nil, old, aad); err != nil {
			return ErrModuleSecretUnavailable
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if value == nil {
		_, err = tx.ExecContext(ctx, "DELETE FROM module_secrets WHERE installation=? AND name=?", id, name)
	} else {
		if err := owner.record(ctx, tx); err != nil {
			return err
		}
		sealed := c.Seal(nil, nil, []byte(*value), aad)
		_, err = tx.ExecContext(ctx, `INSERT INTO module_secrets (installation,name,ciphertext) VALUES (?,?,?)
 ON CONFLICT(installation,name) DO UPDATE SET ciphertext=excluded.ciphertext`, id, name, sealed)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}
