# Written out by supervisor.mjs, which fills in the {{…}} values from the environment.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "host", worker = .host),
    (name = "gateway", external = (address = "{{GATEWAY_ADDRESS}}", http = ())),
    (name = "app-data", disk = (path = "{{DATA_DIR}}", writable = true)),
  ],
  sockets = [(name = "http", address = "{{LISTEN}}", http = (), service = "host")],
);

const host :Workerd.Worker = (
  modules = [(name = "host.js", esModule = embed "host.js")],
  compatibilityDate = "2026-01-01",
  bindings = [
    (name = "LOADER", workerLoader = (limits = (memoryMb = {{APP_MEMORY_MB}}))),
    (name = "GATEWAY", service = "gateway"),
    (name = "DATA", durableObjectNamespace = "AppData"),
    (name = "RUNNER_SECRET", fromEnvironment = "APPS_RUNNER_SECRET"),
  ],
  durableObjectNamespaces = [(className = "AppData", uniqueKey = "orbytlink-app-data", enableSql = true)],
  durableObjectStorage = (localDisk = "app-data"),
);
