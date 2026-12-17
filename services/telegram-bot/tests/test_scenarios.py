"""Semantic fixtures from the approved admin prototype, independent of demo IDs."""
import unittest
from bot.cards import card

# Title / actual workflow outcome / extra fields / required visible evidence.
CASES=[
    ("receipt conflict", "delivered", dict(receiptConflict="second",notificationFailed=True),
     ["Сверьте два номера","second","Сбой оповещения"]),
    ("checks pending","pending",dict(reasons=["phone_pending"]),["Проверяем","телефон"]),
    ("changed city and question","review",dict(reasons=["changed","comment"],comment="У меня другой адрес. "*88,
        offerCity="Казань",connectionCity="Уфа"),["Изменились данные","вопрос клиента","У меня другой адрес. "*88,"Казань","Уфа"]),
    ("uncertain delivery","reconcile",dict(reasons=["unknown"]),["сверка","дубль"]),
    ("backoff","ready",dict(nextAt="2026-12-17T05:30:00Z",attempts=2),["Ожидает передачи","08:30","Попытки передачи · 2"]),
    ("local duplicate","duplicate",dict(primaryReference="первая",reasons=["duplicate"]),["Локальный дубль","первая"]),
    ("phone failure","review",dict(reasons=["phone_failed"]),["Ошибка проверки телефона"]),
    ("contract failure","review",dict(reasons=["contract_failed"]),["Ошибка проверки договора"]),
    ("Movix coverage check failure","review",dict(interest="Movix Pro Voice",reasons=["house_failed"]),["Movix Pro Voice","проверить дом"]),
    ("fallback region","review",dict(reasons=["regional_not_found"]),["резервному профилю"]),
    ("cancellation","blocked",dict(reasons=["customer_refusal"],comment="Не перезванивайте."),["Отмена обращения","Не перезванивайте."]),
    ("callback profile","review",dict(reasons=["missing_profile"],form="Обратный звонок"),["профиля","Обратный звонок"]),
    ("external duplicate","delivered",dict(externalStatus="created_duplicate",externalLeadId="ext"),["Дубль","Имитатор","ext","не требуется"]),
    ("manual and late reply","delivered",dict(lateReceipt=True,externalStatus="operator_verified"),["вручную","Поздний ответ"]),
    ("422 phone","review",dict(reasons=["phone_rejected"]),["отклонил телефон"]),
    ("invalid phone","blocked",dict(reasons=["invalid_phone"]),["Телефон не подтверждён"]),
    ("subscriber","blocked",dict(reasons=["active_contract"]),["действующий договор"]),
    ("unconfirmed","unconfirmed",{},["не подтверждена"]),
    ("missed call","review",dict(reasons=["follow_up"],comment="Пропустил звонок.",primaryReference="первая"),
     ["Повторный вопрос","Пропустил звонок.","первая"]),
    ("no coverage","blocked",dict(reasons=["no_coverage"]),["Нет покрытия"]),
    ("closed","closed",{},["Завершена без передачи"]),
    ("regional incident","review",dict(reasons=["missing_profile"],profileCount=4),["Ожидают профиль · 4"]),
    ("additional timing question","review",dict(reasons=["follow_up"],comment="Когда мне перезвонят?",primaryReference="основная"),
     ["Повторный вопрос","Когда мне перезвонят?","основная"]),
    ("standard accepted","delivered",dict(externalStatus="created",externalLeadId="reply"),["Имитатор","reply","Заявка передана"])
]


class Scenarios(unittest.TestCase):
    def test_decision_cases(self):
        self.assertEqual(len(set(name for name,*_ in CASES)),24)
        for name,outcome,extra,expected in CASES:
            with self.subTest(case=name):
                row=dict(reference="заявка",phone="вымышленный номер",address="Тестовая, дом 7",
                         recipient="simulator",createdAt="2026-12-17T01:00:00Z",outcome=outcome,**extra)
                text=card(row)
                for fragment in expected+["вымышленный номер","Тестовая, дом 7","04:00"]:
                    self.assertIn(fragment,text)
                if outcome=="delivered":
                    self.assertNotIn("Тарифник",text)
