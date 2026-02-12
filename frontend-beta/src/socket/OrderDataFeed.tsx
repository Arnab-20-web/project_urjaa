import { useEffect, useState } from "react";

interface OrderDataFeedProps {
  token: string;
}

export default function OrderDataFeed({ token }: OrderDataFeedProps) {
  const [isConnected, setIsConnected] = useState(false);
  const [feedData, setFeedData] = useState<string[]>([]);

  // Establishing WebSocket connection
  useEffect(() => {
    let ws: WebSocket | null = null;
    let isMounted = true;

    const connectWebSocket = async () => {
      const url =
        "https://api.upstox.com/v2/feed/portfolio-stream-feed/authorize";
      const headers = {
        "Api-Version": "2.0",
        Accept: "application/json",
        Authorization: "Bearer " + token,
      };

      try {
        const response = await fetch(url, {
          method: "GET",
          headers: headers,
        });

        if (!response.ok) {
          throw new Error(
            `Network response was not ok: ${response.statusText}`
          );
        }

        const data = await response.json();

        if (!isMounted) return;

        // Initialize WebSocket with URL obtained from API
        ws = new WebSocket(data.data.authorized_redirect_uri);

        ws.onopen = () => {
          if (!isMounted) return;
          setIsConnected(true);
          console.log("WebSocket connection established");
        };

        ws.onmessage = (event) => {
          if (!isMounted) return;
          console.log("Received message:", event.data);
          setFeedData((currentData) => [...currentData, event.data]);
        };

        ws.onclose = () => {
          if (!isMounted) return;
          setIsConnected(false);
          console.log("Disconnected");
        };

        ws.onerror = (error) => {
          if (!isMounted) return;
          setIsConnected(false);
          console.log("WebSocket error:", error);
        };
      } catch (error) {
        if (error instanceof Error) {
          console.error(error.message);
        }
      }
    };

    connectWebSocket();

    // Proper cleanup function
    return () => {
      isMounted = false;
      if (ws) {
        ws.close();
      }
    };
  }, [token]);

  return (
    <div className="feed-container">
      <div className="header-section">
        <h1>Order Feed</h1>
        <h3 className={`status ${isConnected ? "connected" : "not-connected"}`}>
          Status: <span>{isConnected ? "Connected" : "Not Connected"}</span>
        </h3>
      </div>
      {isConnected && (
        <div className="feed-section">
          <div className="title">Feed</div>
          <div>
            {feedData.map((data, index) => (
              <div key={index} className="feed-item">
                {JSON.stringify(data)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
