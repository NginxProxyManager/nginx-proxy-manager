package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"npm/internal/access"
	"npm/internal/api/httpx"
	"npm/internal/errs"
	"npm/internal/hostsvc"

	"github.com/go-chi/chi/v5"
)

type accessKey struct{}

// RegisterHosts is exported.
func RegisterHosts(r chi.Router) {
	r.Route("/nginx/proxy-hosts", func(r chi.Router) {
		r.Use(requireAccess)
		r.Options("/", noContent)
		r.Get("/", listProxy)
		r.Post("/", createProxy)
		r.Route("/{host_id}", func(r chi.Router) {
			r.Options("/", noContent)
			r.Get("/", getProxy)
			r.Put("/", updateProxy)
			r.Delete("/", deleteProxy)
			r.Options("/enable", noContent)
			r.Post("/enable", enableProxy)
			r.Options("/disable", noContent)
			r.Post("/disable", disableProxy)
			r.Options("/logs", noContent)
			r.Get("/logs", proxyLogs)
		})
	})
	r.Route("/nginx/redirection-hosts", func(r chi.Router) {
		r.Use(requireAccess)
		r.Options("/", noContent)
		r.Get("/", listRedir)
		r.Post("/", createRedir)
		r.Route("/{host_id}", func(r chi.Router) {
			r.Options("/", noContent)
			r.Get("/", getRedir)
			r.Put("/", updateRedir)
			r.Delete("/", deleteRedir)
			r.Options("/enable", noContent)
			r.Post("/enable", enableRedir)
			r.Options("/disable", noContent)
			r.Post("/disable", disableRedir)
		})
	})
	r.Route("/nginx/dead-hosts", func(r chi.Router) {
		r.Use(requireAccess)
		r.Options("/", noContent)
		r.Get("/", listDead)
		r.Post("/", createDead)
		r.Route("/{host_id}", func(r chi.Router) {
			r.Options("/", noContent)
			r.Get("/", getDead)
			r.Put("/", updateDead)
			r.Delete("/", deleteDead)
			r.Options("/enable", noContent)
			r.Post("/enable", enableDead)
			r.Options("/disable", noContent)
			r.Post("/disable", disableDead)
		})
	})
	r.Route("/nginx/streams", func(r chi.Router) {
		r.Use(requireAccess)
		r.Options("/", noContent)
		r.Get("/", listStreams)
		r.Post("/", createStream)
		r.Options("/{host_id}/enable", noContent)
		r.Post("/{host_id}/enable", enableStream)
		r.Options("/{host_id}/disable", noContent)
		r.Post("/{host_id}/disable", disableStream)
		r.Options("/{stream_id}", noContent)
		r.Get("/{stream_id}", getStream)
		r.Put("/{stream_id}", updateStream)
		r.Delete("/{stream_id}", deleteStream)
	})
	r.Route("/nginx/access-lists", func(r chi.Router) {
		r.Use(requireAccess)
		r.Options("/", noContent)
		r.Get("/", listAccess)
		r.Post("/", createAccess)
		r.Route("/{list_id}", func(r chi.Router) {
			r.Options("/", noContent)
			r.Get("/", getAccess)
			r.Put("/", updateAccess)
			r.Delete("/", deleteAccess)
		})
	})
}

func requireAccess(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		a, err := access.Load(bearer(r))
		if err != nil {
			httpx.Error(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), accessKey{}, a)))
	})
}

func noContent(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}

func bearer(r *http.Request) string {
	h := r.Header.Get("Authorization")
	parts := strings.SplitN(h, " ", 2)
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		return parts[1]
	}
	return ""
}

func actor(r *http.Request) *access.Access {
	a, _ := r.Context().Value(accessKey{}).(*access.Access)
	return a
}

func expandQuery(r *http.Request) []string {
	raw := r.URL.Query().Get("expand")
	if raw == "" {
		return nil
	}
	return strings.Split(raw, ",")
}

func searchQuery(r *http.Request) string {
	return r.URL.Query().Get("query")
}

func pathUint(r *http.Request, name string) (uint, error) {
	n, err := strconv.ParseUint(chi.URLParam(r, name), 10, 64)
	if err != nil || n == 0 {
		return 0, errs.Validation("invalid id")
	}
	return uint(n), nil
}

func decode(r *http.Request, dest any) error {
	if r.Body == nil {
		return errs.Validation("invalid request body")
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		return errs.Validation("invalid request body")
	}
	return nil
}

func writeErr(w http.ResponseWriter, r *http.Request, err error) {
	if err == nil {
		return
	}
	if _, ok := err.(*errs.Error); !ok {
		err = errs.Internal(err.Error(), err)
	}
	httpx.Error(w, r, err)
}

func listProxy(w http.ResponseWriter, r *http.Request) {
	rows, err := hostsvc.ListProxyHosts(actor(r), expandQuery(r), searchQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func createProxy(w http.ResponseWriter, r *http.Request) {
	var in hostsvc.ProxyInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.CreateProxyHost(actor(r), in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.Created(w, row)
}

func getProxy(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.GetProxyHost(actor(r), id, expandQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func updateProxy(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var in hostsvc.ProxyInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.UpdateProxyHost(actor(r), id, in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func deleteProxy(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DeleteProxyHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func enableProxy(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.EnableProxyHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func disableProxy(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DisableProxyHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func proxyLogs(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	logs, err := hostsvc.ProxyLogs(actor(r), id, r.URL.Query().Get("type"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, map[string]string{"logs": logs})
}

func listRedir(w http.ResponseWriter, r *http.Request) {
	rows, err := hostsvc.ListRedirectionHosts(actor(r), expandQuery(r), searchQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func createRedir(w http.ResponseWriter, r *http.Request) {
	var in hostsvc.RedirectionInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.CreateRedirectionHost(actor(r), in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.Created(w, row)
}

func getRedir(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.GetRedirectionHost(actor(r), id, expandQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func updateRedir(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var in hostsvc.RedirectionInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.UpdateRedirectionHost(actor(r), id, in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func deleteRedir(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DeleteRedirectionHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func enableRedir(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.EnableRedirectionHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func disableRedir(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DisableRedirectionHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func listDead(w http.ResponseWriter, r *http.Request) {
	rows, err := hostsvc.ListDeadHosts(actor(r), expandQuery(r), searchQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func createDead(w http.ResponseWriter, r *http.Request) {
	var in hostsvc.DeadInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.CreateDeadHost(actor(r), in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.Created(w, row)
}

func getDead(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.GetDeadHost(actor(r), id, expandQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func updateDead(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var in hostsvc.DeadInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.UpdateDeadHost(actor(r), id, in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func deleteDead(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DeleteDeadHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func enableDead(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.EnableDeadHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func disableDead(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DisableDeadHost(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func listStreams(w http.ResponseWriter, r *http.Request) {
	rows, err := hostsvc.ListStreams(actor(r), expandQuery(r), searchQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func createStream(w http.ResponseWriter, r *http.Request) {
	var in hostsvc.StreamInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.CreateStream(actor(r), in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.Created(w, row)
}

func getStream(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "stream_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.GetStream(actor(r), id, expandQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func updateStream(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "stream_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var in hostsvc.StreamInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.UpdateStream(actor(r), id, in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func deleteStream(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "stream_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DeleteStream(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func enableStream(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.EnableStream(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func disableStream(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "host_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DisableStream(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}

func listAccess(w http.ResponseWriter, r *http.Request) {
	rows, err := hostsvc.ListAccessLists(actor(r), expandQuery(r), searchQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, rows)
}

func createAccess(w http.ResponseWriter, r *http.Request) {
	var in hostsvc.AccessListInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.CreateAccessList(actor(r), in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.Created(w, row)
}

func getAccess(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "list_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.GetAccessList(actor(r), id, expandQuery(r))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func updateAccess(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "list_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	var in hostsvc.AccessListInput
	if err := decode(r, &in); err != nil {
		writeErr(w, r, err)
		return
	}
	row, err := hostsvc.UpdateAccessList(actor(r), id, in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, row)
}

func deleteAccess(w http.ResponseWriter, r *http.Request) {
	id, err := pathUint(r, "list_id")
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if err := hostsvc.DeleteAccessList(actor(r), id); err != nil {
		writeErr(w, r, err)
		return
	}
	httpx.OK(w, true)
}
