"""Private one-request stdio worker for IBKR PAPER via TWS. Never listens on a port.
Connects read-only for every action except `placeOrder`/`cancelOrder`, the only ones that may mutate TWS."""
import json
import logging
import math
import os
import re
import sys

logging.disable(logging.CRITICAL)
MAX_INPUT = 8192
MAX_OUTPUT = 512 * 1024
ACTIONS = ("account", "positions", "orders", "order", "contract", "placeOrder", "cancelOrder", "quote", "optionChain")
WRITE_ACTIONS = ("placeOrder", "cancelOrder")
ORDER_WAIT_SECONDS = 5
SNAPSHOT_WAIT_SECONDS = 5
ENV_KEYS = ("IBKR_TWS_HOST", "IBKR_TWS_PORT", "IBKR_CLIENT_ID", "IBKR_PAPER_ACCOUNT_ID")
ACCOUNT_TAGS = ("NetLiquidation", "TotalCashValue", "BuyingPower", "GrossPositionValue")
EQUITY_SYMBOL = re.compile(r"[A-Z]{1,6}(?:\.[A-Z]{1,2})?")


class WorkerFailure(Exception):
    def __init__(self, code, status=None):
        self.code = code
        self.status = status


def closed_object(value, required, optional=()):
    if not isinstance(value, dict) or not set(required).issubset(value) or set(value) - set(required) - set(optional):
        raise WorkerFailure("INVALID_PROTOCOL", status=422)


def parse_request(value):
    closed_object(value, ("version", "action"), ("params",))
    if value["version"] != 1 or isinstance(value["version"], bool) or value["action"] not in ACTIONS:
        raise WorkerFailure("INVALID_PROTOCOL", status=422)
    action = value["action"]
    params = value.get("params", {})
    if action == "order":
        closed_object(params, ("id",))
        if not isinstance(params["id"], str) or not re.fullmatch(r"[1-9][0-9]{0,18}", params["id"]):
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
    elif action == "contract":
        closed_object(params, ("symbol", "expiry", "strike", "right"), optional=("quote",))
        if "quote" in params and params["quote"] != "true":
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
        if (not isinstance(params["symbol"], str) or not re.fullmatch(r"[A-Z]{1,6}", params["symbol"])
                or not isinstance(params["expiry"], str) or not re.fullmatch(r"20[2-9][0-9][01][0-9][0-3][0-9]", params["expiry"])
                or not isinstance(params["strike"], str) or not re.fullmatch(r"[1-9][0-9]{0,6}(\.[0-9]{1,4})?", params["strike"])
                or params["right"] not in ("C", "P")):
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
    elif action in ("quote", "optionChain"):
        closed_object(params, ("symbol",))
        if not isinstance(params["symbol"], str) or not re.fullmatch(EQUITY_SYMBOL, params["symbol"]):
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
    elif action == "cancelOrder":
        closed_object(params, ("id",))
        if not isinstance(params["id"], str) or not re.fullmatch(r"[1-9][0-9]{0,18}", params["id"]):
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
    elif action == "placeOrder":
        closed_object(params, ("instrument",), ("symbol", "expiry", "strike", "right", "quantity", "limitPrice", "side"))
        if params.get("instrument") == "EQUITY":
            closed_object(params, ("instrument", "symbol", "quantity", "limitPrice"), optional=("side",))
            if not isinstance(params["symbol"], str) or not re.fullmatch(r"[A-Z]{1,6}(?:\.[A-Z]{1,2})?", params["symbol"]):
                raise WorkerFailure("INVALID_PROTOCOL", status=422)
            if "side" in params and params["side"] not in ("BUY", "SELL"):
                raise WorkerFailure("INVALID_PROTOCOL", status=422)
        elif params.get("instrument") == "OPTION":
            closed_object(params, ("instrument", "symbol", "expiry", "strike", "right", "quantity", "limitPrice"), optional=("side",))
            if (not isinstance(params["symbol"], str) or not re.fullmatch(r"[A-Z]{1,6}", params["symbol"])
                    or not isinstance(params["expiry"], str) or not re.fullmatch(r"20[2-9][0-9][01][0-9][0-3][0-9]", params["expiry"])
                    or not isinstance(params["strike"], str) or not re.fullmatch(r"[1-9][0-9]{0,6}(\.[0-9]{1,4})?", params["strike"])
                    or params["right"] not in ("C", "P")):
                raise WorkerFailure("INVALID_PROTOCOL", status=422)
            if "side" in params and params["side"] not in ("BUY", "SELL"):
                raise WorkerFailure("INVALID_PROTOCOL", status=422)
        else:
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
        if (not isinstance(params["quantity"], str) or not re.fullmatch(r"[1-9][0-9]{0,8}", params["quantity"])
                or not isinstance(params["limitPrice"], str) or not re.fullmatch(r"[1-9][0-9]{0,6}(\.[0-9]{1,4})?", params["limitPrice"])):
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
    else:
        closed_object(params, ())
    return action, params


def read_env():
    credentials = {key: os.environ.get(key, "") for key in ENV_KEYS}
    if any(not credentials[key] for key in ("IBKR_TWS_HOST", "IBKR_CLIENT_ID", "IBKR_PAPER_ACCOUNT_ID")):
        raise WorkerFailure("CONFIGURATION_INCOMPLETE")
    if not re.fullmatch(r"[1-9][0-9]{3}", credentials["IBKR_TWS_PORT"] or ""):
        raise WorkerFailure("CONFIGURATION_INCOMPLETE")
    if not re.fullmatch(r"[1-9][0-9]{0,8}", credentials["IBKR_CLIENT_ID"]):
        raise WorkerFailure("CONFIGURATION_INCOMPLETE")
    return credentials


def connect(credentials, mutate=False):
    paper_id = credentials.get("IBKR_PAPER_ACCOUNT_ID", "")
    if paper_id != "AUTO" and not re.fullmatch(r"DU[A-Z0-9]+", paper_id):
        raise WorkerFailure("TRADING_LIVE_ENVIRONMENT_BLOCKED")
    from ib_async import IB
    ib = IB()
    ib.connect(credentials["IBKR_TWS_HOST"], int(credentials["IBKR_TWS_PORT"]),
               clientId=int(credentials["IBKR_CLIENT_ID"]), timeout=10, readonly=not mutate)
    accounts = ib.managedAccounts()
    paper_accounts = [acc for acc in accounts if re.fullmatch(r"DU[A-Z0-9]+", acc)]
    if not paper_accounts:
        ib.disconnect()
        raise WorkerFailure("TRADING_LIVE_ENVIRONMENT_BLOCKED")
    if paper_id == "AUTO" or not paper_id:
        credentials["IBKR_PAPER_ACCOUNT_ID"] = paper_accounts[0]
        os.environ["IBKR_PAPER_ACCOUNT_ID"] = paper_accounts[0]
    elif credentials["IBKR_PAPER_ACCOUNT_ID"] not in accounts:
        ib.disconnect()
        raise WorkerFailure("TRADING_LIVE_ENVIRONMENT_BLOCKED")
    return ib


def contract_fields(contract):
    return {"secType": contract.secType, "symbol": contract.symbol, "localSymbol": contract.localSymbol,
            "lastTradeDateOrContractMonth": getattr(contract, "lastTradeDateOrContractMonth", "") or "",
            "right": getattr(contract, "right", "") or "", "strike": getattr(contract, "strike", 0.0) or 0.0}


def _clean_price(value):
    return None if value is None or (isinstance(value, float) and math.isnan(value)) else value


def _decimal_str(value):
    text = f"{value:.4f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text if text else "0"


def quote_payload(ib, contract):
    """IMD-02/IMD-04: snapshot puntual, sin suscripcion continua; un campo sin dato de TWS queda None, nunca cero."""
    ticker = ib.reqMktData(contract, "", snapshot=True)
    for _ in range(SNAPSHOT_WAIT_SECONDS * 2):
        if not math.isnan(ticker.last) or not math.isnan(ticker.bid) or not math.isnan(ticker.ask):
            break
        ib.sleep(0.5)
    result = {"last": _clean_price(ticker.last), "bid": _clean_price(ticker.bid), "ask": _clean_price(ticker.ask)}
    ib.cancelMktData(contract)
    return result


def trade_payload(trade):
    order, status, contract = trade.order, trade.orderStatus, trade.contract
    return {"orderId": order.orderId, "permId": order.permId, "action": order.action,
            "orderType": order.orderType, "tif": order.tif, "totalQuantity": order.totalQuantity,
            "lmtPrice": order.lmtPrice if order.lmtPrice not in (None, 0) else None,
            "auxPrice": order.auxPrice if order.auxPrice not in (None, 0) else None,
            "status": status.status, "filled": status.filled, "remaining": status.remaining,
            "avgFillPrice": status.avgFillPrice if status.avgFillPrice not in (None, 0) else None,
            **contract_fields(contract),
            "multiplier": getattr(contract, "multiplier", "") or "",
            "currency": getattr(contract, "currency", "") or ""}


def execute(action, params, ib):
    # Rescue: every read is scoped to the configured PAPER account; never flatten accounts.
    account_id = os.environ["IBKR_PAPER_ACCOUNT_ID"]
    if action == "account":
        rows = [item for item in ib.accountSummary() if item.account == account_id and item.tag in ACCOUNT_TAGS and item.currency == "USD"]
        values = {}
        for item in rows:
            if item.tag in values and values[item.tag] != item.value:
                raise WorkerFailure("UPSTREAM_UNEXPECTED_RESPONSE")
            values[item.tag] = item.value
        if any(tag not in values for tag in ("NetLiquidation", "TotalCashValue", "BuyingPower")):
            raise WorkerFailure("UPSTREAM_UNEXPECTED_RESPONSE")
        return {"accountId": account_id, "currency": "USD",
                **{tag: values.get(tag) for tag in ACCOUNT_TAGS}}
    if action == "positions":
        portfolio = list(ib.portfolio())
        if any(not getattr(item, "account", None) for item in portfolio):
            raise WorkerFailure("UPSTREAM_UNEXPECTED_RESPONSE")
        return {"items": [{"position": item.position, "averageCost": item.averageCost,
                            "marketPrice": item.marketPrice, "marketValue": item.marketValue,
                            "unrealizedPNL": item.unrealizedPNL, **contract_fields(item.contract),
                            "multiplier": getattr(item.contract, "multiplier", "") or "",
                            "currency": getattr(item.contract, "currency", "") or ""}
                           for item in portfolio if item.account == account_id]}
    if action in ("orders", "order"):
        ib.reqAllOpenOrders()
        all_trades = list(ib.openTrades()) + list(ib.reqCompletedOrders(apiOnly=False))
        if any(not getattr(t.order, "account", None) for t in all_trades):
            raise WorkerFailure("UPSTREAM_UNEXPECTED_RESPONSE")
        trades = [t for t in all_trades if t.order.account == account_id]
        if action == "order":
            # orderId solo es valido en la sesion que origino la orden; permId es estable entre sesiones
            # (el puente abre una conexion nueva en cada consulta, nunca reutiliza la original).
            match = next((t for t in trades if str(t.order.orderId) == params["id"] or str(t.order.permId) == params["id"]), None)
            if match is None:
                raise WorkerFailure("NOT_FOUND", status=404)
            return trade_payload(match)
        return {"items": [trade_payload(t) for t in trades]}
    if action == "contract":
        from ib_async import Option
        candidate = Option(params["symbol"], params["expiry"], float(params["strike"]), params["right"],
                            exchange="SMART", currency="USD")
        qualified = ib.qualifyContracts(candidate)
        resolved = qualified[0] if qualified else None
        if resolved is None:
            raise WorkerFailure("NOT_FOUND", status=404)
        result = {"conId": resolved.conId, "localSymbol": resolved.localSymbol,
                  "multiplier": resolved.multiplier, "exchange": resolved.exchange, "currency": resolved.currency,
                  "underlying": resolved.symbol, "right": resolved.right, "strike": resolved.strike,
                  "lastTradeDateOrContractMonth": resolved.lastTradeDateOrContractMonth}
        if params.get("quote") == "true":
            result.update(quote_payload(ib, resolved))
        return result
    if action == "quote":
        from ib_async import Stock
        candidate = Stock(params["symbol"], "SMART", "USD")
        qualified = ib.qualifyContracts(candidate)
        resolved = qualified[0] if qualified else None
        if resolved is None:
            raise WorkerFailure("NOT_FOUND", status=404)
        return quote_payload(ib, resolved)
    if action == "optionChain":
        from ib_async import Stock
        candidate = Stock(params["symbol"], "SMART", "USD")
        qualified = ib.qualifyContracts(candidate)
        resolved = qualified[0] if qualified else None
        if resolved is None:
            raise WorkerFailure("NOT_FOUND", status=404)
        chains = ib.reqSecDefOptParams(resolved.symbol, "", "STK", resolved.conId)
        chain = next((c for c in chains if c.exchange == "SMART"), chains[0] if chains else None)
        if chain is None:
            raise WorkerFailure("NOT_FOUND", status=404)
        return {"expirations": sorted(chain.expirations), "strikes": [_decimal_str(s) for s in sorted(chain.strikes)]}
    if action == "cancelOrder":
        ib.reqAllOpenOrders()
        match = next((t for t in ib.openTrades() if getattr(t.order, "account", None) == account_id
                      and (str(t.order.orderId) == params["id"] or str(t.order.permId) == params["id"])), None)
        if match is None:
            raise WorkerFailure("NOT_FOUND", status=404)
        ib.cancelOrder(match.order)
        for _ in range(ORDER_WAIT_SECONDS * 2):
            if match.orderStatus.status in ("Cancelled", "ApiCancelled", "PendingCancel"):
                break
            ib.sleep(0.5)
        return trade_payload(match)
    if action == "placeOrder":
        from ib_async import Stock, Option, Order
        if params["instrument"] == "EQUITY":
            candidate = Stock(params["symbol"], "SMART", "USD")
            side = params.get("side", "BUY")
        else:
            candidate = Option(params["symbol"], params["expiry"], float(params["strike"]), params["right"],
                                exchange="SMART", currency="USD")
            side = params.get("side", "SELL")
        qualified = ib.qualifyContracts(candidate)
        contract = qualified[0] if qualified else None
        if contract is None:
            raise WorkerFailure("NOT_FOUND", status=404)
        order = Order(account=account_id, action=side, orderType="LMT", totalQuantity=float(params["quantity"]),
                       lmtPrice=float(params["limitPrice"]), tif="DAY")
        trade = ib.placeOrder(contract, order)
        for _ in range(ORDER_WAIT_SECONDS * 2):
            if trade.orderStatus.status not in ("", "PendingSubmit"):
                break
            ib.sleep(0.5)
        return trade_payload(trade)
    raise WorkerFailure("INVALID_PROTOCOL")


def main():
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    ib = None
    try:
        if len(raw) > MAX_INPUT:
            raise WorkerFailure("INVALID_PROTOCOL", status=422)
        action, params = parse_request(json.loads(raw.decode("utf-8")))
        credentials = read_env()
        ib = connect(credentials, mutate=action in WRITE_ACTIONS)
        payload = execute(action, params, ib)
        reply = json.dumps({"ok": True, "payload": payload})
    except WorkerFailure as failure:
        reply = json.dumps({"ok": False, "status": failure.status or 503, "code": failure.code})
    except Exception:  # noqa: BLE001 - never leak native TWS/ib_async error text
        reply = json.dumps({"ok": False, "status": 503, "code": "UPSTREAM_UNEXPECTED_RESPONSE"})
    finally:
        if ib is not None:
            try:
                ib.disconnect()
            except Exception:  # noqa: BLE001
                pass
    data = reply.encode("utf-8")
    sys.stdout.buffer.write(data[:MAX_OUTPUT])


if __name__ == "__main__":
    main()
