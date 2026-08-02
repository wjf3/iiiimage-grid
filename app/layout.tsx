import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "iiiimage grid",
  description: "A 1,000-plot generative image canvas",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
