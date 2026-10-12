"""A browser error labels the selected price kind without claiming a new amount."""
import pytest
import browser_watch as B
from test_browser_watch import W, URL, device, observation


@pytest.mark.parametrize('kind,label', [('card', 'с банками-партнёрами'), ('regular', 'с другими банками')])
def test_browser_error_labels_price_kind_and_retains_previous_price(W, kind, label):
    wid = B.create(W, 1, URL, kind)
    token = device(W)
    B.observe(W, token, observation(W, token), lambda uid: True)
    for _ in range(W.FAILS_WARN):
        B.observe(W, token, observation(W, token, error='Браузер не получил цену за отведённое время'), lambda uid: True)
    events = W.take_events()
    assert len(events) == 1
    assert '\nВид цены: ' + label in events[0]['text']
    assert '\nЦена: ' not in events[0]['text']
    assert W.get(1, wid)['last_num'] == 2874
