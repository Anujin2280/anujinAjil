import './globals.css';

export const metadata = {
  title: 'Inkwell — Scanlation Studio',
  description: 'A workspace for cleaning and typesetting comics.'
};
export default function Layout({children}) {
  return <html lang="en"><body>{children}</body></html>;
}
