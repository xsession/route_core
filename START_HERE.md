# Start RouteCore Offline Studio

## Windows

1. Install Node.js 22.5 or newer.
2. Extract the release ZIP.
3. Double-click `run.cmd`.
4. The editor opens in the default browser and stores application settings in the release folder’s `data` directory.

## Linux or macOS

```bash
chmod +x run.sh
./run.sh
```

## Direct command

```bash
node apps/studio/server/main.mjs --open --project ./RouteCore-Demonstration.routecore
```

The project file in this command is part of the release ZIP. In a clone of the repository leave `--project …`
out: a demonstration project is made at the first start.

The application listens only on the local loopback interface, on a free port; the terminal prints the address.
Add `--port 4173` to keep one address. Stop it with `Ctrl+C` in the terminal that launched it.

Create new projects from **File → New project…**. Open existing `.routecore` files (legacy `.ohcad` files are also accepted) from **File → Open project…**.

Next: the [tutorial](docs/TUTORIAL.md), the [user guide](docs/USER_GUIDE.md) and
[troubleshooting](docs/TROUBLESHOOTING.md).
