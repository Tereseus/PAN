package dev.pan.app.sensor

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CarBatteryTest {
    // BatteryManager: STATUS_UNKNOWN 1, CHARGING 2, DISCHARGING 3, FULL 5; HEALTH_UNKNOWN 1, GOOD 2.
    @Test fun noBatteryIsACar() = assertTrue(SensorContext.carBattery(false, 1, 1, 0))
    @Test fun theJoyingFakeBatteryIsACar() = assertTrue(SensorContext.carBattery(true, 1, 1, 0))
    @Test fun aPhoneOnBatteryIsNot() = assertFalse(SensorContext.carBattery(true, 3, 2, 0))
    @Test fun aPhoneChargingIsNot() = assertFalse(SensorContext.carBattery(true, 2, 2, 2))
    @Test fun aFullPhoneIsNot() = assertFalse(SensorContext.carBattery(true, 5, 2, 1))
}
