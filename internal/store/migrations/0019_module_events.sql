CREATE TABLE module_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    source TEXT NOT NULL,
    type TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    data TEXT NOT NULL
);

CREATE TRIGGER trim_module_events AFTER INSERT ON module_events
BEGIN
    DELETE FROM module_events WHERE id <= NEW.id - 1000;
END;

CREATE TRIGGER publish_deploy_finished AFTER UPDATE OF status ON deploy_events
WHEN OLD.status = 'pending' AND NEW.status IN ('success', 'failed')
BEGIN
    INSERT INTO module_events (source, type, schema_version, data)
    VALUES ('core', 'deploy.finished', 1, json_object(
        'deploy_id', NEW.id, 'service', NEW.service_name,
        'stack', NEW.stack_name, 'status', NEW.status
    ));
END;
