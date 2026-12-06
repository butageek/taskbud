import { useEffect, useState } from "react";
import { Toaster as Sonner, toast } from "sonner";
import { useUi } from "../store/ui";

export function Toaster() {
  const theme = useUi((s) => s.theme);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const dark = theme === "dark" || (theme === "system" && systemDark);
  return (
    <Sonner
      theme={dark ? "dark" : "light"}
      position="bottom-right"
      closeButton
      gap={8}
      offset={20}
      toastOptions={{
        style: { borderRadius: 10, fontSize: 13, boxShadow: "var(--shadow-pop)" },
      }}
    />
  );
}

export { toast };
