import { useEffect, useState } from "react";
import { Spinner } from "@fluentui/react-components";
import { Login } from "./components/Login";
import { Shell } from "./components/Shell";
import { store, useAppState } from "./hooks";

export default function App() {
  const state = useAppState();
  const [restoring, setRestoring] = useState(true);

  useEffect(() => {
    let alive = true;
    void store.restore().finally(() => alive && setRestoring(false));
    return () => {
      alive = false;
    };
  }, []);

  if (restoring) {
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center" }}>
        <Spinner label="Starting…" />
      </div>
    );
  }
  return state.session ? <Shell /> : <Login />;
}
