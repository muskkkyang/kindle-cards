import { connectVault } from "./lib/vaultClient";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import "./styles.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Missing #root application mount point.");
}

const view = createRoot(root);
connectVault()
  .then((vault) =>
    view.render(
      <StrictMode>
        <AppErrorBoundary>
          <App vault={vault} />
        </AppErrorBoundary>
      </StrictMode>,
    ),
  )
  .catch((error) =>
    view.render(
      <main role="alert">
        <h2>未打开阅读资料库</h2>
        <p>{String(error.message)}</p>
        <button onClick={() => location.reload()}>重新连接</button>
      </main>,
    ),
  );
