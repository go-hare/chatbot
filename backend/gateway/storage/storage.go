package storage

import "context"

// BlobStore abstracts binary object storage for uploaded files and metadata.
// When configured (e.g. S3BlobStore), multi-node gateways share uploaded attachments
// without relying on node-local UPLOADS_DIR disks.
type BlobStore interface {
	Put(ctx context.Context, key, contentType string, data []byte) error
	Get(ctx context.Context, key string) (data []byte, found bool, err error)
	Delete(ctx context.Context, key string) error
}
