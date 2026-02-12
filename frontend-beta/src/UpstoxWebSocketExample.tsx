import OrderDataFeed from "./socket/OrderDataFeed";
import MarketDataFeed from "./socket/MarketDataFeed";

function UpstoxWebSocketExample() {
  // Replace with your actual Upstox access token
  const auth_token = "YOUR_ACCESS_TOKEN_HERE";

  return (
    <div className="app-container">
      <MarketDataFeed token={auth_token} />
      <OrderDataFeed token={auth_token} />
    </div>
  );
}

export default UpstoxWebSocketExample;
