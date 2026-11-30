-- 우체국 실운송장으로 배달완료 시각을 대조한 뒤 주기 조회를 시작한다.
update private.delivery_tracking_settings
   set provider = 'router',
       poll_interval_minutes = 60,
       enabled_at = statement_timestamp(),
       updated_at = statement_timestamp(),
       auto_delivery_enabled = true
 where singleton and not auto_delivery_enabled;
