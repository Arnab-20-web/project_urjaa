import requests
from datetime import datetime, timedelta
import json
from calendar import monthcalendar

def get_market_holidays(access_token):
    """Fetch market holidays from Upstox API"""
    url = 'https://api.upstox.com/v2/market/holidays'
    headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': f'Bearer {access_token}'
    }

    response = requests.get(url, headers=headers)

    if response.status_code == 200:
        data = response.json()
        # Extract holiday dates and convert to datetime objects
        holidays = []
        if 'data' in data:
            for holiday in data['data']:
                holiday_date = datetime.strptime(holiday['date'], '%Y-%m-%d').date()
                holidays.append(holiday_date)
        return holidays
    else:
        print(f"Failed to retrieve holidays. Status code: {response.status_code}")
        return []

def get_tuesdays_of_month(year, month):
    """Get all Tuesdays in a given month"""
    tuesdays = []
    cal = monthcalendar(year, month)

    for week in cal:
        # Tuesday is at index 1 (0=Monday, 1=Tuesday, etc.)
        if week[1] != 0:
            tuesdays.append(datetime(year, month, week[1]).date())

    return tuesdays

def adjust_for_holiday(expiry_date, holidays):
    """If expiry falls on holiday, move to previous trading day"""
    adjusted_date = expiry_date

    # Check if expiry date is a holiday
    while adjusted_date in holidays:
        adjusted_date = adjusted_date - timedelta(days=1)
        # Also skip weekends
        while adjusted_date.weekday() in [5, 6]:  # Saturday=5, Sunday=6
            adjusted_date = adjusted_date - timedelta(days=1)

    return adjusted_date

def calculate_nifty_expiries(access_token, months_ahead=12):
    """Calculate Nifty expiry dates for upcoming months"""
    # Get market holidays
    holidays = get_market_holidays(access_token)
    holiday_dates = set(holidays)

    current_date = datetime.now().date()
    expiries = []

    # Calculate expiries for next N months
    for i in range(months_ahead):
        target_date = current_date + timedelta(days=30*i)
        year = target_date.year
        month = target_date.month

        # Get all Tuesdays in the month
        tuesdays = get_tuesdays_of_month(year, month)

        # Filter only future dates
        future_tuesdays = [t for t in tuesdays if t >= current_date]

        if not future_tuesdays:
            continue

        # First 3 Tuesdays are weekly expiries
        for idx, tuesday in enumerate(future_tuesdays[:3]):
            adjusted_date = adjust_for_holiday(tuesday, holiday_dates)
            expiries.append({
                "expiry_type": "Weekly",
                "week_number": idx + 1,
                "original_date": tuesday.strftime('%Y-%m-%d'),
                "adjusted_date": adjusted_date.strftime('%Y-%m-%d'),
                "is_adjusted": tuesday != adjusted_date,
                "day_of_week": adjusted_date.strftime('%A'),
                "month": adjusted_date.strftime('%B %Y')
            })

        # Last Tuesday of the month is monthly expiry
        if future_tuesdays:
            # Get the last Tuesday of the month (not just future ones, but actual last Tuesday)
            all_tuesdays = get_tuesdays_of_month(year, month)
            last_tuesday = all_tuesdays[-1] if all_tuesdays else None

            if last_tuesday and last_tuesday >= current_date:
                adjusted_date = adjust_for_holiday(last_tuesday, holiday_dates)
                expiries.append({
                    "expiry_type": "Monthly",
                    "week_number": len(all_tuesdays),
                    "original_date": last_tuesday.strftime('%Y-%m-%d'),
                    "adjusted_date": adjusted_date.strftime('%Y-%m-%d'),
                    "is_adjusted": last_tuesday != adjusted_date,
                    "day_of_week": adjusted_date.strftime('%A'),
                    "month": adjusted_date.strftime('%B %Y')
                })

    # Remove duplicates and sort by date
    unique_expiries = []
    seen_dates = set()

    for expiry in expiries:
        date_key = expiry['adjusted_date']
        if date_key not in seen_dates:
            unique_expiries.append(expiry)
            seen_dates.add(date_key)

    unique_expiries.sort(key=lambda x: x['adjusted_date'])

    return unique_expiries

def main():
    # Replace with your actual access token
    access_token = 'eyJ0eXAiOiJKV1QiLCJrZXlfaWQiOiJza192MS4wIiwiYWxnIjoiSFMyNTYifQ.eyJzdWIiOiIzSkNVOVUiLCJqdGkiOiI2OTZhZmI3YTNkODJjNDc2OGI2OGM4MDEiLCJpc011bHRpQ2xpZW50IjpmYWxzZSwiaXNQbHVzUGxhbiI6dHJ1ZSwiaWF0IjoxNzY4NjE4ODc0LCJpc3MiOiJ1ZGFwaS1nYXRld2F5LXNlcnZpY2UiLCJleHAiOjE3Njg2ODcyMDB9.HPZcm9fLY139EhSDniQGr1TssQapZ78qr0dySNDTn7E'

    print("Fetching market holidays and calculating Nifty expiries...\n")

    # Calculate expiries for next 12 months
    expiries = calculate_nifty_expiries(access_token, months_ahead=12)

    # Create output JSON
    output = {
        "generated_at": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        "total_expiries": len(expiries),
        "expiries": expiries
    }

    # Print formatted JSON
    print(json.dumps(output, indent=2))

    # Save to file
    with open('nifty_expiries.json', 'w') as f:
        json.dump(output, f, indent=2)

    print("\n✓ Expiry dates saved to 'nifty_expiries.json'")

    # Print summary
    print(f"\n{'='*80}")
    print(f"UPCOMING NIFTY EXPIRIES SUMMARY")
    print(f"{'='*80}")
    print(f"{'Type':<10} {'Original Date':<15} {'Adjusted Date':<15} {'Day':<10} {'Status'}")
    print(f"{'-'*80}")

    for exp in expiries[:20]:  # Show first 20
        status = "⚠ ADJUSTED" if exp['is_adjusted'] else "✓ Normal"
        print(f"{exp['expiry_type']:<10} {exp['original_date']:<15} {exp['adjusted_date']:<15} {exp['day_of_week']:<10} {status}")

if __name__ == "__main__":
    main()
