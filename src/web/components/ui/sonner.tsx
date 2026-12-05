import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useDarkMode } from "@/lib/theme";

export function Toaster(props: ToasterProps) {
  const dark = useDarkMode();
  return <Sonner theme={dark ? "dark" : "light"} {...props} />;
}
