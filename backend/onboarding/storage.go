package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type objectStorage struct {
	client *s3.Client
	bucket string
}

func newObjectStorage(ctx context.Context) (*objectStorage, error) {
	bucket := os.Getenv("B2_BUCKET")
	endpoint := os.Getenv("B2_ENDPOINT")
	region := os.Getenv("B2_REGION")
	keyID := os.Getenv("B2_KEY_ID")
	applicationKey := os.Getenv("B2_APPLICATION_KEY")
	values := []string{bucket, endpoint, region, keyID, applicationKey}
	configured := 0
	for _, value := range values {
		if value != "" {
			configured++
		}
	}
	if configured == 0 {
		return nil, nil
	}
	if configured != len(values) {
		return nil, fmt.Errorf("B2_BUCKET, B2_ENDPOINT, B2_REGION, B2_KEY_ID, and B2_APPLICATION_KEY must all be configured")
	}

	cfg, err := config.LoadDefaultConfig(ctx,
		config.WithRegion(region),
		config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(keyID, applicationKey, "")),
	)
	if err != nil {
		return nil, fmt.Errorf("load object storage configuration: %w", err)
	}
	cfg.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
	cfg.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
	client := s3.NewFromConfig(cfg, func(options *s3.Options) {
		options.BaseEndpoint = aws.String(endpoint)
		options.UsePathStyle = true
	})
	return &objectStorage{client: client, bucket: bucket}, nil
}

func mediaSuffix(contentType string) (string, error) {
	switch contentType {
	case "image/jpeg":
		return ".jpg", nil
	case "image/png":
		return ".png", nil
	case "image/webp":
		return ".webp", nil
	case "video/mp4":
		return ".mp4", nil
	case "video/webm":
		return ".webm", nil
	default:
		return "", fmt.Errorf("unsupported media type")
	}
}

func (storage *objectStorage) mediaKey(prefix, userID, contentType string) (string, error) {
	suffix, err := mediaSuffix(contentType)
	if err != nil {
		return "", err
	}
	randomID := make([]byte, 16)
	if _, err := rand.Read(randomID); err != nil {
		return "", fmt.Errorf("create media identifier: %w", err)
	}
	randomID[6] = (randomID[6] & 0x0f) | 0x40
	randomID[8] = (randomID[8] & 0x3f) | 0x80
	id := fmt.Sprintf("%x-%x-%x-%x-%x", randomID[0:4], randomID[4:6], randomID[6:8], randomID[8:10], randomID[10:16])
	return filepath.ToSlash(filepath.Join(prefix, userID, id+suffix)), nil
}

func (storage *objectStorage) presignMediaUpload(ctx context.Context, userID, uploadType, filename, contentType string) (string, string, error) {
	if strings.TrimSpace(filename) == "" {
		return "", "", fmt.Errorf("filename is required")
	}
	prefix := ""
	switch uploadType {
	case "clip":
		prefix = "clips"
	case "post":
		prefix = "posts"
	default:
		return "", "", fmt.Errorf("unsupported upload type")
	}
	key, err := storage.mediaKey(prefix, userID, contentType)
	if err != nil {
		return "", "", err
	}
	request, err := s3.NewPresignClient(storage.client).PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(storage.bucket),
		Key:         aws.String(key),
		ContentType: aws.String(contentType),
	}, s3.WithPresignExpires(15*time.Minute))
	if err != nil {
		return "", "", fmt.Errorf("create media upload URL: %w", err)
	}
	return key, request.URL, nil
}

func (storage *objectStorage) uploadAvatar(ctx context.Context, userID string, file io.Reader, contentType string) (string, error) {
	var suffix string
	switch contentType {
	case "image/jpeg":
		suffix = ".jpg"
	case "image/png":
		suffix = ".png"
	case "image/webp":
		suffix = ".webp"
	default:
		return "", fmt.Errorf("unsupported image type")
	}

	randomID := make([]byte, 12)
	if _, err := rand.Read(randomID); err != nil {
		return "", fmt.Errorf("create image identifier: %w", err)
	}
	key := filepath.ToSlash(filepath.Join("avatars", userID, hex.EncodeToString(randomID)+suffix))
	body, err := io.ReadAll(io.LimitReader(file, 5<<20))
	if err != nil {
		return "", fmt.Errorf("read avatar: %w", err)
	}
	_, err = storage.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(storage.bucket),
		Key:           aws.String(key),
		Body:          bytes.NewReader(body),
		ContentLength: aws.Int64(int64(len(body))),
		ContentType:   aws.String(contentType),
	})
	if err != nil {
		return "", fmt.Errorf("upload avatar: %w", err)
	}
	return key, nil
}

func (storage *objectStorage) avatarURL(ctx context.Context, key string) (string, error) {
	presigner := s3.NewPresignClient(storage.client)
	request, err := presigner.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(storage.bucket),
		Key:    aws.String(key),
	}, s3.WithPresignExpires(15*time.Minute))
	if err != nil {
		return "", fmt.Errorf("create avatar URL: %w", err)
	}
	return request.URL, nil
}

func (storage *objectStorage) uploadPostMedia(ctx context.Context, userID string, file io.Reader, contentType string) (string, error) {
	limit := int64(100 << 20)
	key, err := storage.mediaKey("posts", userID, contentType)
	if err != nil {
		return "", err
	}
	body, err := io.ReadAll(io.LimitReader(file, limit))
	if err != nil {
		return "", fmt.Errorf("read media: %w", err)
	}
	_, err = storage.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(storage.bucket), Key: aws.String(key),
		Body: bytes.NewReader(body), ContentLength: aws.Int64(int64(len(body))), ContentType: aws.String(contentType),
	})
	if err != nil {
		return "", fmt.Errorf("upload media: %w", err)
	}
	return key, nil
}

func (storage *objectStorage) mediaURL(ctx context.Context, key string) (string, error) {
	presigner := s3.NewPresignClient(storage.client)
	request, err := presigner.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(storage.bucket), Key: aws.String(key),
	}, s3.WithPresignExpires(time.Hour))
	if err != nil {
		return "", fmt.Errorf("create media URL: %w", err)
	}
	return request.URL, nil
}

func (storage *objectStorage) deleteObject(ctx context.Context, key string) error {
	_, err := storage.client.DeleteObject(ctx, &s3.DeleteObjectInput{
		Bucket: aws.String(storage.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return fmt.Errorf("delete media object: %w", err)
	}
	return nil
}

func (storage *objectStorage) objectExists(ctx context.Context, key string) error {
	_, err := storage.client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(storage.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return fmt.Errorf("verify media object: %w", err)
	}
	return nil
}

func imageContentType(file io.Reader) (io.Reader, string, error) {
	header := make([]byte, 512)
	count, err := file.Read(header)
	if err != nil && err != io.EOF {
		return nil, "", err
	}
	contentType := http.DetectContentType(header[:count])
	if !strings.HasPrefix(contentType, "image/") {
		return nil, "", fmt.Errorf("file must be an image")
	}
	return io.MultiReader(bytes.NewReader(header[:count]), file), contentType, nil
}
