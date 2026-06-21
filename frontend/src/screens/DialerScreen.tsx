import { useParams } from "react-router-dom";

// Placeholder for Phase 9 (Live Dialer View). Screen 1 navigates here once a
// session is started; the polling-driven view is implemented in the next phase.
export function DialerScreen() {
  const { id } = useParams<{ id: string }>();

  return (
    <main className="screen">
      <h1>Live Dialer View</h1>
      <p>Session {id} is running. The live view arrives in Phase 9.</p>
    </main>
  );
}
