import { createRoot } from "react-dom/client";
import { watchSystemTheme } from "@/design-system";
import "../app.css";
import { StandaloneEditor } from "./StandaloneEditor";
import { takeNote } from "./windowSession";

watchSystemTheme("system");
const session = takeNote();
createRoot(document.getElementById("root")!).render(
  location.hash === "#detach" && !session ? (
    <p role="alert">无法接手笔记，请回到原工作台重试。</p>
  ) : (
    <StandaloneEditor session={session} />
  ),
);
