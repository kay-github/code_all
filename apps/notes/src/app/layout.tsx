import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "免登录临时笔记本",
  description: "输入空间密码即可访问、复制和下载内容的临时笔记空间",
  icons: {
    icon: "/icon.svg",
    shortcut: "/icon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
