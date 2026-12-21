package api

import (
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path/filepath"
	"strings"

	"npm/embed"
	"npm/internal/api/httpx"
	"npm/internal/errs"
	"npm/internal/setup"

	"github.com/go-chi/chi/v5"
)

var (
	assetsSub fs.FS
	errIsDir  = errors.New("path is dir")
)

// Setup is exported.
func Setup() error { return setup.Run() }

// IsSetup is exported.
func IsSetup() (bool, error) { return setup.IsSetup() }

func extra() http.Handler {
	r := chi.NewRouter()
	RegisterIdentity(r)
	RegisterHosts(r)
	RegisterCerts(r)
	return r
}

// func notFound(path string) error {
// 	return errs.NotFound(path)
// }

// NotFound is a json error handler for 404's and method not allowed.
// It also serves the react frontend as embedded files in the golang binary.
func notFound() func(http.ResponseWriter, *http.Request) {
	assetsSub, _ = fs.Sub(embed.Assets, "assets")

	return func(w http.ResponseWriter, r *http.Request) {
		defaultFile := "index.html"
		path := strings.TrimLeft(r.URL.Path, "/")

		isAPI := len(path) >= 4 && path[0:4] == "api/"

		if path == "" {
			path = defaultFile
		}

		err := tryRead(assetsSub, path, w)
		switch err {
		case errIsDir:
			err = tryRead(assetsSub, defaultFile, w)
			if err != nil {
				httpx.Error(w, r, errs.NotFound(path))
				return
			}
		case nil:
			return
		}

		// Check if the path has an extension and not in the "/api" path
		ext := filepath.Ext(path)
		if !isAPI && ext == "" {
			// Not an api endpoint and Not a specific file, return the default index file
			err := tryRead(assetsSub, defaultFile, w)
			if err == nil {
				return
			}
		}

		httpx.Error(w, r, errs.NotFound(path))
	}
}

func tryRead(folder fs.FS, requestedPath string, w http.ResponseWriter) error {
	f, err := folder.Open(requestedPath)
	if err != nil {
		return err
	}

	// nolint: errcheck
	defer f.Close()

	stat, _ := f.Stat()
	if stat.IsDir() {
		return errIsDir
	}

	contentType := mime.TypeByExtension(filepath.Ext(requestedPath))
	w.Header().Set("Content-Type", contentType)
	_, err = io.Copy(w, f)
	return err
}
