package sqlschema

import _ "embed"

// SchemaSQL contains the idempotent PostgreSQL DDL for the IM service.
//go:embed im.sql
var SchemaSQL string
