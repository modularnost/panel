package store

import (
	"context"
	"crypto/cipher"
	"database/sql"
	"errors"
	"regexp"
	"strings"
)

type ModuleOwner struct {
	Name      string
	ServiceID string
	Digest    string
	Catalog   bool
}

func (o ModuleOwner) ID() string { return o.Name + ":" + o.ServiceID }

var moduleDigest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
var ErrModuleStorageConflict = errors.New("module storage ownership or destination changed")

func (o ModuleOwner) Matches(target ModuleOwner) bool {
	return o.Name == target.Name && o.ServiceID != target.ServiceID && o.Catalog == target.Catalog &&
		moduleDigest.MatchString(o.Digest) && o.Digest == target.Digest
}

func (o ModuleOwner) record(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO module_owners (installation,digest,catalog) VALUES (?,?,?) ON CONFLICT DO NOTHING", o.ID(), o.Digest, o.Catalog)
	return err
}

func (d *DB) ModuleOwners(ctx context.Context) ([]ModuleOwner, error) {
	rows, err := d.QueryContext(ctx, `SELECT installation,digest,catalog FROM module_owners
 WHERE installation IN (SELECT installation FROM module_settings UNION SELECT installation FROM module_secrets)
 ORDER BY installation`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ModuleOwner
	for rows.Next() {
		var o ModuleOwner
		var id string
		if err := rows.Scan(&id, &o.Digest, &o.Catalog); err != nil {
			return nil, err
		}
		o.Name, o.ServiceID, _ = strings.Cut(id, ":")
		out = append(out, o)
	}
	return out, rows.Err()
}

// A nil target purges only the panel data for the confirmed source.
func (d *DB) RecoverModuleStorage(ctx context.Context, source ModuleOwner, target *ModuleOwner, c cipher.AEAD) error {
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, "DELETE FROM module_owners WHERE installation=? AND digest=? AND catalog=?", source.ID(), source.Digest, source.Catalog)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrModuleStorageConflict
	}
	if target != nil {
		if !source.Matches(*target) {
			return ErrModuleStorageConflict
		}
		var busy bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM module_settings WHERE installation=?
 UNION ALL SELECT 1 FROM module_secrets WHERE installation=?)`, target.ID(), target.ID()).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return ErrModuleStorageConflict
		}
		if err := target.record(ctx, tx); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE module_settings SET installation=? WHERE installation=?", target.ID(), source.ID()); err != nil {
			return err
		}
		if err := copySecrets(ctx, tx, source.ID(), target.ID(), c); err != nil {
			return err
		}
	} else if _, err := tx.ExecContext(ctx, "DELETE FROM module_settings WHERE installation=?", source.ID()); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM module_secrets WHERE installation=?", source.ID()); err != nil {
		return err
	}
	return tx.Commit()
}

func copySecrets(ctx context.Context, tx *sql.Tx, source, target string, c cipher.AEAD) error {
	rows, err := tx.QueryContext(ctx, "SELECT name,ciphertext FROM module_secrets WHERE installation=?", source)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if c == nil {
			return ErrModuleSecretUnavailable
		}
		var name string
		var sealed []byte
		if err := rows.Scan(&name, &sealed); err != nil {
			return err
		}
		value, err := c.Open(nil, nil, sealed, []byte(source+"\x00"+name))
		if err != nil {
			return ErrModuleSecretUnavailable
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO module_secrets (installation,name,ciphertext) VALUES (?,?,?)", target, name, c.Seal(nil, nil, value, []byte(target+"\x00"+name))); err != nil {
			return err
		}
	}
	return rows.Err()
}
