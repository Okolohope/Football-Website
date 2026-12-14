package main

import (
	"strings"
	"testing"
)

func TestMediaKeyUsesOwnerPrefixUUIDAndContentTypeExtension(t *testing.T) {
	storage := &objectStorage{}
	for _, test := range []struct {
		contentType string
		prefix      string
		extension   string
	}{
		{contentType: "video/mp4", prefix: "clips", extension: ".mp4"},
		{contentType: "image/webp", prefix: "posts", extension: ".webp"},
	} {
		key, err := storage.mediaKey(test.prefix, "user_123", test.contentType)
		if err != nil {
			t.Fatalf("mediaKey returned an error: %v", err)
		}
		parts := strings.Split(key, "/")
		if len(parts) != 3 || parts[0] != test.prefix || parts[1] != "user_123" {
			t.Fatalf("unexpected media key: %q", key)
		}
		name := parts[2]
		if !strings.HasSuffix(name, test.extension) || !validMediaID(strings.TrimSuffix(name, test.extension)) {
			t.Fatalf("media key should contain a UUID and %s suffix: %q", test.extension, key)
		}
	}
}

func TestMediaSuffixRejectsUnsupportedContentType(t *testing.T) {
	if _, err := mediaSuffix("application/octet-stream"); err == nil {
		t.Fatal("unsupported content type should be rejected")
	}
}
