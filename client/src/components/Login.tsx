import { useState, type FormEvent } from "react";
import {
  Body1,
  Button,
  Card,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle1,
  Tab,
  TabList,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ChatMultiple24Regular } from "@fluentui/react-icons";
import { useAsyncAction } from "../hooks";
import { store } from "../hooks";

const useStyles = makeStyles({
  root: { height: "100%", display: "grid", placeItems: "center", padding: "16px" },
  logo: {
    width: "40px",
    height: "40px",
    borderRadius: "12px",
    display: "grid",
    placeItems: "center",
    color: "#fff",
    backgroundImage: "linear-gradient(135deg, #7c70ee, #2bb7d9)",
    boxShadow: "0 6px 18px rgba(124,112,238,0.45)",
  },
  card: {
    width: "min(400px, 100%)",
    padding: "28px",
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    borderRadius: "20px",
    backgroundColor: "color-mix(in srgb, var(--colorNeutralBackground1) 78%, transparent)",
    boxShadow: tokens.shadow64,
  },
  brand: { display: "flex", alignItems: "center", gap: "10px" },
  form: { display: "flex", flexDirection: "column", gap: "12px" },
});

const SERVER_KEY = "discordlite.server";

function savedServer(): string {
  try {
    return window.localStorage.getItem(SERVER_KEY) ?? "http://localhost:8080";
  } catch {
    return "http://localhost:8080";
  }
}

export function Login() {
  const s = useStyles();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [server, setServer] = useState(savedServer);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAsyncAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await store.signIn(server, mode, username, password);
      try {
        window.localStorage.setItem(SERVER_KEY, server);
      } catch {
        /* storage unavailable: the address just isn't remembered */
      }
    });
  };

  return (
    <div className={`${s.root} login-bg`}>
      <Card className={`${s.card} login-card`}>
        <div className={s.brand}>
          <span className={s.logo}>
            <ChatMultiple24Regular />
          </span>
          <Subtitle1>Discord Lite</Subtitle1>
        </div>
        <TabList selectedValue={mode} onTabSelect={(_, d) => setMode(d.value as "login" | "register")}>
          <Tab value="login">Sign in</Tab>
          <Tab value="register">Create account</Tab>
        </TabList>
        <form className={s.form} onSubmit={submit}>
          <Field label="Server address" hint="Where your Discord Lite server is running">
            <Input value={server} onChange={(_, d) => setServer(d.value)} placeholder="192.168.1.10:8080" />
          </Field>
          <Field label="Username" hint={mode === "register" ? "3-32 letters, digits, _ or -" : undefined}>
            <Input value={username} onChange={(_, d) => setUsername(d.value)} autoComplete="username" autoFocus />
          </Field>
          <Field label="Password" hint={mode === "register" ? "At least 8 characters" : undefined}>
            <Input
              type="password"
              value={password}
              onChange={(_, d) => setPassword(d.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
          </Field>
          {error && (
            <MessageBar intent="error">
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
          <Button type="submit" appearance="primary" disabled={busy || !username || !password || !server}>
            {busy ? <Spinner size="tiny" /> : mode === "login" ? "Sign in" : "Create account"}
          </Button>
        </form>
        <Body1 style={{ color: tokens.colorNeutralForeground3 }}>
          Your messages are stored on the server you connect to.
        </Body1>
      </Card>
    </div>
  );
}
