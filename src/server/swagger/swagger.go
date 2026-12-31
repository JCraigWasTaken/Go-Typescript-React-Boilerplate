package swagger

import (
	"io/fs"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	swaggerFiles "github.com/swaggo/files/v2"
)

// ReadDocFunc reads a document from the swag registry.
type ReadDocFunc func(optionalName ...string) (string, error)

// Handler serves the Swagger UI and its document from the swag v2 registry.
func Handler(readDoc ReadDocFunc) gin.HandlerFunc {
	return newHandler(readDoc, swaggerFiles.FS)
}

func newHandler(readDoc ReadDocFunc, assets fs.FS) gin.HandlerFunc {
	fileServer := http.StripPrefix("/api/swagger", http.FileServer(http.FS(assets)))
	index, err := fs.ReadFile(assets, "index.html")
	if err != nil {
		panic(err)
	}
	initializer, err := fs.ReadFile(assets, "swagger-initializer.js")
	if err != nil {
		panic(err)
	}
	initializer = []byte(strings.Replace(
		string(initializer),
		`url: "https://petstore.swagger.io/v2/swagger.json"`,
		`url: "doc.json"`,
		1,
	))

	return func(c *gin.Context) {
		switch c.Param("any") {
		case "/", "/index.html":
			c.Data(http.StatusOK, "text/html; charset=utf-8", index)
		case "/doc.json":
			doc, err := readDoc("swagger")
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load API definition"})
				return
			}
			c.Data(http.StatusOK, "application/json; charset=utf-8", []byte(doc))
		case "/swagger-initializer.js":
			// The embedded bundle defaults to the public petstore. Point it at
			// this server's document so the UI and doc.json use one registry.
			c.Data(http.StatusOK, "application/javascript; charset=utf-8", initializer)
		default:
			fileServer.ServeHTTP(c.Writer, c.Request)
		}
	}
}
