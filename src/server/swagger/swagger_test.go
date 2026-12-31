package swagger

import (
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	swaggerFiles "github.com/swaggo/files/v2"
)

func newTestRouter(readDoc ReadDocFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/api/swagger/*any", Handler(readDoc))
	return router
}

func request(router http.Handler, path string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
	return response
}

type failingAssetFS struct {
	fs.FS
	fail string
}

func (f failingAssetFS) Open(name string) (fs.File, error) {
	if name == f.fail {
		return nil, errors.New("asset unavailable")
	}
	return f.FS.Open(name)
}

func expectPanic(t *testing.T, fn func()) {
	t.Helper()
	defer func() {
		if recover() == nil {
			t.Error("Expected an asset read failure to panic")
		}
	}()
	fn()
}

func TestHandler_AssetReadErrors(t *testing.T) {
	for _, asset := range []string{"index.html", "swagger-initializer.js"} {
		t.Run(asset, func(t *testing.T) {
			expectPanic(t, func() {
				newHandler(func(optionalName ...string) (string, error) {
					return "", nil
				}, failingAssetFS{FS: swaggerFiles.FS, fail: asset})
			})
		})
	}
}

func TestHandler_DocumentSuccess(t *testing.T) {
	var requestedName string
	router := newTestRouter(func(optionalName ...string) (string, error) {
		requestedName = optionalName[0]
		return `{"openapi":"3.1.0"}`, nil
	})

	response := request(router, "/api/swagger/doc.json")

	if response.Code != http.StatusOK {
		t.Fatalf("Expected status OK but received %d", response.Code)
	}
	if requestedName != "swagger" {
		t.Errorf("Expected the swagger registry name but received %q", requestedName)
	}
	if contentType := response.Header().Get("Content-Type"); contentType != "application/json; charset=utf-8" {
		t.Errorf("Expected JSON content type but received %q", contentType)
	}
	if !strings.Contains(response.Body.String(), `"openapi":"3.1.0"`) {
		t.Errorf("Expected the OpenAPI document in the response, got %q", response.Body.String())
	}
}

func TestHandler_DocumentReadError(t *testing.T) {
	router := newTestRouter(func(optionalName ...string) (string, error) {
		return "", errors.New("registry unavailable")
	})

	response := request(router, "/api/swagger/doc.json")

	if response.Code != http.StatusInternalServerError {
		t.Fatalf("Expected status Internal Server Error but received %d", response.Code)
	}
	if strings.Contains(response.Body.String(), "registry unavailable") {
		t.Errorf("Expected the internal error not to leak, got %q", response.Body.String())
	}
}

func TestHandler_ServesLocalUIAssets(t *testing.T) {
	router := newTestRouter(func(optionalName ...string) (string, error) {
		t.Fatal("UI assets must not read the document registry")
		return "", nil
	})

	index := request(router, "/api/swagger/index.html")
	if index.Code != http.StatusOK || !strings.Contains(index.Body.String(), "Swagger UI") {
		t.Errorf("Expected the Swagger UI index, got status %d and body %q", index.Code, index.Body.String())
	}

	root := request(router, "/api/swagger/")
	if root.Code != http.StatusOK || !strings.Contains(root.Body.String(), "Swagger UI") {
		t.Errorf("Expected the Swagger UI root, got status %d and body %q", root.Code, root.Body.String())
	}

	initializer := request(router, "/api/swagger/swagger-initializer.js")
	if initializer.Code != http.StatusOK {
		t.Fatalf("Expected the UI initializer to load but received %d", initializer.Code)
	}
	if !strings.Contains(initializer.Body.String(), `url: "doc.json"`) {
		t.Errorf("Expected the initializer to use the local document, got %q", initializer.Body.String())
	}
	if strings.Contains(initializer.Body.String(), "petstore.swagger.io") {
		t.Errorf("Expected no petstore fallback in the initializer, got %q", initializer.Body.String())
	}

	style := request(router, "/api/swagger/swagger-ui.css")
	if style.Code != http.StatusOK {
		t.Errorf("Expected a static UI asset to load but received %d", style.Code)
	}
}
