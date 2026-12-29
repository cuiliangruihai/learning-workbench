import { useEffect, useState, type ComponentType } from "react";

export type LazyPanel<Props extends object> = ComponentType<Props> & {
  preload: () => Promise<void>;
};

// Newly mounted Suspense boundaries kept the loading message visible for ~300 ms
// on localhost. Render on module resolution and skip the loading state on reopen.
export function loadPanel<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): LazyPanel<Props> {
  let cached: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;

  const Panel: LazyPanel<Props> = function Panel(props: Props) {
    const [Component, setComponent] = useState(() => cached);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      if (Component) return;
      let active = true;
      pending ??= load();
      pending.then(
        (panel) => {
          cached = panel;
          if (active) setComponent(() => panel);
        },
        () => {
          pending = undefined;
          if (active) setFailed(true);
        },
      );
      return () => {
        active = false;
      };
    }, [Component]);

    if (Component) return <Component {...props} />;
    if (failed) {
      return (
        <p className="mw-pad" role="alert">
          加载失败，请保存其他改动后刷新页面重试。
        </p>
      );
    }
    return (
      <p className="mw-muted mw-pad" role="status">
        加载中…
      </p>
    );
  };

  Panel.preload = () => {
    if (cached) return Promise.resolve();
    pending ??= load();
    return pending.then(
      (panel) => {
        cached = panel;
      },
      () => {
        pending = undefined;
      },
    );
  };

  return Panel;
}
