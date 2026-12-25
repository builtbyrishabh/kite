import { contextBridge, ipcRenderer } from "electron";
import type { API } from "../core/commands.ts";

const api: API = {
  snapshot: (have?: number) => ipcRenderer.invoke("kite:snapshot", have),
  act: command => ipcRenderer.invoke("kite:act", command),
  mail: value => ipcRenderer.invoke("kite:mail", value),
  discovery: value => ipcRenderer.invoke("kite:discovery", value),
  workspace: demo => ipcRenderer.invoke("kite:workspace", demo),
  onChange(listener) {
    const update = () => listener();
    ipcRenderer.on("kite:changed", update);
    return () => ipcRenderer.removeListener("kite:changed", update);
  },
};
contextBridge.exposeInMainWorld("kite", api);
